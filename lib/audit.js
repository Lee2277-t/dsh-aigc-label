// 只看 OOXML 包中的信号。规则独立于 CLI 和宿主，新增规则会自动进入报告目录。
import path from 'node:path'
import {
  CUSTOM_PART,
  DEFAULT_EXTENSIONS,
  InputError,
  PROPERTY_NAME,
  STATUS,
  inspectPackageLabel,
  loadPackage,
  mdCell,
  relPath,
  resolveInput,
  walk,
} from './core.js'
import { formatAuditHtml } from './audit-html.js'

const MACRO_EXTENSIONS = ['.docm', '.xlsm', '.pptm']
const AUDIT_EXTENSIONS = [...DEFAULT_EXTENSIONS, ...MACRO_EXTENSIONS]
const SEVERITIES = ['info', 'warn', 'error']
const BOUNDARY = '基于 OOXML 部件的只读启发式扫描，不分析正文内容，不提供法律意见。'
const FIX = '修法：按规则核对原件，在 Office 中检查并处理后重新扫描。'

function xml(pkg, name) {
  const data = pkg.map.get(name)
  if (!data) return ''
  const bom = data.length >= 2 ? data.readUInt16BE(0) : 0
  const encoding = bom === 0xfffe ? 'utf-16le' : bom === 0xfeff ? 'utf-16be' : 'utf-8'
  // CDATA 保留为文本，里面的示例标记不参与结构匹配。
  return new TextDecoder(encoding).decode(data).replace(/<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>/g,
    (_, literal) => literal?.replace(/&/g, '&amp;').replace(/</g, '&lt;') ?? '')
}

function decodeXml(value) {
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
  return value.replace(/&(#x[\da-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (raw, entity) => {
    if (entity[0] !== '#') return entities[entity]
    const code = Number(entity.replace(/^#x/, '0x').replace(/^#/, ''))
    return code <= 0x10ffff ? String.fromCodePoint(code) : raw
  })
}

function tags(source, name) {
  // 属性可用单双引号，且引号里的 > 不结束标签。
  return source.matchAll(new RegExp(`<(?:[\\w.-]+:)?${name}(?=[\\s/>])((?:[^>"']|"[^"]*"|'[^']*')*)>`, 'g'))
}

function attribute(source, name, matchLocalName = false) {
  for (const [, key, double, single] of source.matchAll(/([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    if ((matchLocalName ? key.split(':').at(-1) : key) === name) return decodeXml(double ?? single)
  }
  return ''
}

function clip(value, limit) {
  return Array.from(value).slice(0, limit).join('')
}

function metadata(pkg, part, names) {
  const source = xml(pkg, part)
  const fields = {}
  for (const field of names) {
    const name = field.split(':').at(-1)
    for (const match of tags(source, name)) {
      if (match[1].endsWith('/')) continue
      const start = match.index + match[0].length
      // 元数据字段是简单文本，遇到下一段标记时结束。
      const value = decodeXml(source.slice(start).match(/^[^<]*/)[0])
      if (value.trim()) {
        fields[field] = clip(value, 80)
        break
      }
    }
  }
  const hits = Object.entries(fields)
  return hits.length ? { detail: hits.map(([key, value]) => `${key}=${value}`).join('，'), evidence: { fields } } : null
}

function partNames(pkg, pattern) {
  return [...pkg.map.keys()].filter((name) => pattern.test(name)).sort()
}

function partFinding(parts) {
  return parts.length ? { detail: parts.join('，'), evidence: { parts } } : null
}

function* externalRelationships(pkg) {
  for (const part of partNames(pkg, /\.rels$/i)) {
    for (const [, attrs] of tags(xml(pkg, part), 'Relationship')) {
      if (attribute(attrs, 'TargetMode') !== 'External') continue
      yield { part, type: attribute(attrs, 'Type'), target: attribute(attrs, 'Target').trim() }
    }
  }
}

function localTarget(target) {
  const drive = target.match(/^[a-z]:(?=[/\\])/i)?.[0]
  if (drive) return drive.toUpperCase() + '…'
  if (/^file:/i.test(target) || target.startsWith('\\\\') || /^\/(?:Users|home)\//.test(target)) return 'file:…'
  return null
}

function shortTarget(target) {
  // 只留下网络目标的协议和主机，避免在报告里泄漏认证信息、路径或查询参数。
  if (/^file:/i.test(target)) return 'file:'
  const scheme = target.match(/^https?:/i)?.[0].toLowerCase()
  if (scheme) {
    try {
      const { hostname } = new URL(target)
      return clip(hostname ? `${scheme}//${hostname}` : scheme, 120)
    } catch {
      return scheme
    }
  }
  if (/^(?:\\\\|[a-z]:[/\\]|\/(?!\/))/i.test(target)) return 'file:'
  if (target.startsWith('//')) return shortTarget(`https:${target}`).replace(/^https:/, '')
  return clip(target, 120)
}

function worksheets(pkg) {
  const targets = new Map()
  for (const [, attrs] of tags(xml(pkg, 'xl/_rels/workbook.xml.rels'), 'Relationship')) {
    if (attribute(attrs, 'Type').split('/').at(-1) !== 'worksheet' || attribute(attrs, 'TargetMode') === 'External') continue
    const target = attribute(attrs, 'Target')
    // 工作表编号与显示顺序无关。包内目标可以相对工作簿，也可以从包根起算。
    if (target) targets.set(attribute(attrs, 'Id'), path.posix.resolve('/xl', target).slice(1))
  }
  const sheets = new Map(partNames(pkg, /^xl\/worksheets\/[^/]+\.xml$/i).map((part) => [part, part]))
  for (const [, attrs] of tags(xml(pkg, 'xl/workbook.xml'), 'sheet')) {
    const part = targets.get(attribute(attrs, 'id', true))
    if (part) sheets.set(part, attribute(attrs, 'name') || part)
  }
  return sheets
}

function hiddenSize(source, tag) {
  let count = 0
  for (const [, attrs] of tags(source, tag)) {
    if (!['1', 'true'].includes(attribute(attrs, 'hidden'))) continue
    if (tag === 'col') {
      // 一个 col 元素可以覆盖一段列，报告实际隐藏列数。
      const min = Number(attribute(attrs, 'min'))
      const max = Number(attribute(attrs, 'max'))
      if (Number.isInteger(min) && Number.isInteger(max) && min >= 1 && max >= min && max <= 16384) {
        count += max - min + 1
        continue
      }
    }
    count++
  }
  return count
}

const AUDIT_RULES = [
  {
    id: 'AIGC-001', severity: 'error', title: 'AIGC 隐式标识缺失或不完整',
    detect(_pkg, _file, { status, missing, reason }) {
      if (status !== STATUS.MISSING && status !== STATUS.INCOMPLETE) return null
      const detail = status === STATUS.MISSING ? reason ?? 'AIGC 属性为空' : `缺项：${missing.join('，')}`
      return { detail, evidence: { status, missing, reason } }
    },
  },
  {
    id: 'AIGC-002', severity: 'error', title: '读不了 OOXML 包',
    detect(_pkg, _file, { status, reason }) {
      return status === STATUS.BROKEN ? { detail: reason, evidence: { reason } } : null
    },
  },
  {
    id: 'META-001', severity: 'warn', title: '作者信息',
    detect: (pkg) => metadata(pkg, 'docProps/core.xml', ['dc:creator', 'cp:lastModifiedBy']),
  },
  {
    id: 'META-002', severity: 'warn', title: '公司或经理信息',
    detect: (pkg) => metadata(pkg, 'docProps/app.xml', ['Company', 'Manager']),
  },
  {
    id: 'META-003', severity: 'info', title: '自定义属性',
    detect(pkg) {
      const source = xml(pkg, CUSTOM_PART)
      const properties = []
      for (const match of tags(source, 'property')) {
        const name = attribute(match[1], 'name')
        if (!name || name === PROPERTY_NAME) continue
        const inner = source.slice(match.index + match[0].length)
        const type = match[1].endsWith('/') ? null : inner.match(/^\s*<(?:[\w.-]+:)?([\w.-]+)(?=[\s/>])/)?.[1] ?? null
        properties.push({ name, type })
      }
      return properties.length
        ? { detail: properties.map(({ name, type }) => type ? `${name}（${type}）` : name).join('，'), evidence: { properties } }
        : null
    },
  },
  {
    id: 'META-004', severity: 'info', title: '文档缩略图',
    detect: (pkg) => partFinding(partNames(pkg, /^docProps\/thumbnail\.[^/]+$/i)),
  },
  {
    id: 'REV-001', severity: 'warn', title: '未接受的修订',
    detect(pkg) {
      const pattern = 'ins|del|moveFrom|moveTo|moveFromRangeStart|moveFromRangeEnd|moveToRangeStart|moveToRangeEnd|' +
        'rPrChange|pPrChange|tblPrChange|tblGridChange|tblPrExChange|trPrChange|tcPrChange|sectPrChange|cellIns|cellDel|cellMerge'
      const markers = [...new Set([...tags(xml(pkg, 'word/document.xml'), `(?:${pattern})`)]
        .map(([tag]) => tag.match(/^<([^\s/>]+)/)[1]))].sort()
      const parts = partNames(pkg, /^xl\/revisions\/[^/]+\.xml$/i)
      return markers.length || parts.length ? { detail: [...markers, ...parts].join('，'), evidence: { markers, parts } } : null
    },
  },
  {
    id: 'CMT-001', severity: 'warn', title: '批注',
    detect(pkg) {
      const parts = partNames(pkg, /^(?:word\/comments\.xml|xl\/comments(?:\/comment)?[^/]*\.xml|xl\/threadedComments\/[^/]+\.xml|ppt\/comments\/[^/]+\.xml)$/i)
      if (!parts.length) return null
      const authors = new Set()
      for (const part of parts) {
        const source = xml(pkg, part)
        for (const [, attrs] of tags(source, '(?:comment|threadedComment|cm)')) {
          const author = attribute(attrs, 'author', true)
          if (author) authors.add(author)
        }
        // Excel 传统批注在独立的 authors 列表中记录姓名。
        for (const match of source.matchAll(/<(?:[\w.-]+:)?author\s*>([^<]+)<\//g)) {
          authors.add(decodeXml(match[1]))
        }
      }
      const names = [...authors].sort()
      const detail = parts.join('，') + (names.length ? `（作者：${names.join('，')}）` : '')
      return { detail, evidence: { parts, authors: names } }
    },
  },
  {
    id: 'HID-001', severity: 'warn', title: '隐藏工作表',
    detect(pkg) {
      const sheets = []
      for (const [, attrs] of tags(xml(pkg, 'xl/workbook.xml'), 'sheet')) {
        const state = attribute(attrs, 'state')
        if (state === 'hidden' || state === 'veryHidden') sheets.push({ name: attribute(attrs, 'name'), state })
      }
      return sheets.length
        ? { detail: sheets.map(({ name, state }) => `${name}（${state}）`).join('，'), evidence: { sheets } }
        : null
    },
  },
  {
    id: 'HID-002', severity: 'info', title: '隐藏幻灯片',
    detect(pkg) {
      const hiddenRelations = new Set()
      let count = 0
      for (const [, attrs] of tags(xml(pkg, 'ppt/presentation.xml'), 'sldId')) {
        if (attribute(attrs, 'show') !== '0') continue
        count++
        hiddenRelations.add(attribute(attrs, 'r:id'))
      }
      // Office 也会把 show 写在幻灯片本身。经关系表去重，避免同一张算两遍。
      const alreadyCounted = new Set()
      for (const [, attrs] of tags(xml(pkg, 'ppt/_rels/presentation.xml.rels'), 'Relationship')) {
        if (!hiddenRelations.has(attribute(attrs, 'Id')) || attribute(attrs, 'TargetMode') === 'External') continue
        const target = attribute(attrs, 'Target')
        alreadyCounted.add(path.posix.resolve('/ppt', target).slice(1))
      }
      for (const part of partNames(pkg, /^ppt\/slides\/[^/]+\.xml$/i)) {
        if (alreadyCounted.has(part)) continue
        const slide = tags(xml(pkg, part), 'sld').next().value
        if (slide && ['0', 'false'].includes(attribute(slide[1], 'show'))) count++
      }
      return count ? { detail: `${count} 张隐藏幻灯片`, evidence: { count } } : null
    },
  },
  {
    id: 'HID-003', severity: 'warn', title: '隐藏工作表行或列',
    detect(pkg, file) {
      if (!['.xlsx', '.xlsm'].includes(path.extname(file).toLowerCase())) return null
      const sheets = []
      for (const [part, name] of worksheets(pkg)) {
        const source = xml(pkg, part)
        const hiddenRows = hiddenSize(source, 'row')
        const hiddenColumns = hiddenSize(source, 'col')
        if (hiddenRows || hiddenColumns) sheets.push({ name, hiddenRows, hiddenColumns })
      }
      return sheets.length ? {
        detail: sheets.map(({ name, hiddenRows, hiddenColumns }) => `${name}（${hiddenRows} 行，${hiddenColumns} 列）`).join('，'),
        evidence: { sheets },
      } : null
    },
  },
  {
    id: 'LNK-001', severity: 'warn', title: '外部链接',
    detect(pkg) {
      const parts = partNames(pkg, /^xl\/externalLinks\/externalLink[^/]*\.xml$/i)
      const relationships = [...externalRelationships(pkg)].map((rel) => ({ ...rel, target: shortTarget(rel.target) }))
      const links = relationships.map(({ part, type, target }) => `${part} ${type} → ${target}`)
      return parts.length || links.length ? { detail: [...parts, ...links].join('，'), evidence: { parts, relationships } } : null
    },
  },
  {
    id: 'LNK-002', severity: 'warn', title: '外部链接指向本机路径',
    detect(pkg) {
      const relationships = []
      for (const { part, type, target } of externalRelationships(pkg)) {
        if (!/^(?:hyperlink|external(?:link(?:path)?)?)$/i.test(type.split('/').at(-1))) continue
        const redacted = localTarget(target)
        if (redacted) relationships.push({ part, type, target: redacted })
      }
      return relationships.length ? {
        detail: relationships.map(({ part, target }) => `${part} → ${target}`).join('，'),
        evidence: { relationships },
      } : null
    },
  },
  {
    id: 'MACRO-001', severity: 'warn', title: '宏或启用宏的格式',
    detect(pkg, file) {
      const parts = partNames(pkg, /^(?:word|xl|ppt)\/vbaProject\.bin$/i)
      if (/macroEnabled/i.test(xml(pkg, '[Content_Types].xml'))) parts.push('[Content_Types].xml')
      const ext = path.extname(file).toLowerCase()
      const extension = MACRO_EXTENSIONS.includes(ext) ? ext : null
      const signals = extension ? [...parts, `${extension}（扩展名本身表明可执行内容）`] : parts
      return signals.length ? { detail: signals.join('，'), evidence: { parts, extension } } : null
    },
  },
  {
    id: 'MACRO-002', severity: 'error', title: '无宏扩展名与宏内容不符',
    detect(pkg, file) {
      const extension = path.extname(file).toLowerCase()
      if (!DEFAULT_EXTENSIONS.includes(extension)) return null
      const parts = partNames(pkg, /(?:^|\/)vbaProject\.bin$/i)
      const contentTypes = '[Content_Types].xml'
      for (const [, attrs] of tags(xml(pkg, contentTypes), '(?:Default|Override)')) {
        if (!/(?:^|[.+])macroEnabled(?=[.+]|$)/i.test(attribute(attrs, 'ContentType'))) continue
        parts.push(contentTypes)
        break
      }
      return parts.length ? { detail: `${extension} 含宏信号：${parts.join('，')}`, evidence: { parts, extension } } : null
    },
  },
  {
    id: 'EMB-001', severity: 'warn', title: '嵌入对象',
    detect: (pkg) => partFinding(partNames(pkg, /^(?:(?:word|xl|ppt)\/embeddings\/.+|word\/oleObject[^/]*\.bin)$/i)),
  },
  {
    id: 'SIG-001', severity: 'info', title: '数字签名',
    detect(pkg) {
      const hit = partFinding(partNames(pkg, /^_xmlsignatures\/.+/i))
      if (hit) hit.detail += '（修改文件可能使签名失效）'
      return hit
    },
  },
]

function ruleIds(value, option) {
  const ids = Array.isArray(value) ? value : value.split(',')
  const normalized = ids.map((id) => id.trim()).filter(Boolean)
  for (const id of normalized) {
    if (!AUDIT_RULES.some((rule) => rule.id === id)) throw new InputError(`${option} 包含未知规则：${id}`)
  }
  return new Set(normalized)
}

function scan(file, rules) {
  let pkg
  let reason
  try {
    pkg = loadPackage(file)
  } catch (e) {
    // 文件系统错误会带绝对路径，报告已有相对文件名足以定位。
    reason = e.path ? '读不到文件（' + e.code + '）。请检查文件权限与可读性后重试。' : e.message
  }
  let aigc = { status: STATUS.BROKEN, parsed: null, missing: [], reason }
  if (pkg) {
    const { info, inspected, status } = inspectPackageLabel(pkg)
    const { parsed, missing } = inspected
    const label = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
    aigc = { status, parsed: label, missing, reason: info.reason }
  }
  const findings = []
  for (const { id, severity, title, detect } of rules) {
    if (!pkg && id !== 'AIGC-002') continue
    const hit = detect(pkg, file, aigc)
    if (hit) findings.push({ id, severity, title, ...hit })
  }
  return { status: aigc.status, aigc, findings }
}

function auditDirectory(relativePath) {
  const slash = relativePath.indexOf('/')
  return slash < 0 ? '.' : relativePath.slice(0, slash)
}

export function auditPath(raw, { failOn = 'error', strict = false, minSeverity = 'info', rules = '', ignore = '' } = {}) {
  if (failOn !== 'never' && !SEVERITIES.includes(failOn)) throw new InputError('fail-on 只能是 error、warn、info 或 never。')
  if (!SEVERITIES.includes(minSeverity)) throw new InputError('min-severity 只能是 info、warn 或 error。')
  if (strict) failOn = 'warn'
  const selected = ruleIds(rules, 'rules')
  const ignored = ruleIds(ignore, 'ignore')
  const enabled = AUDIT_RULES.filter(({ id }) => (!selected.size || selected.has(id)) && !ignored.has(id))

  const input = resolveInput(raw)
  if (input.error) throw new InputError(input.error.replace(/^ERROR: /, ''))
  const { p: root, isFile } = input
  const files = isFile ? [root].filter((file) => AUDIT_EXTENSIONS.includes(path.extname(file).toLowerCase())) : walk(root, AUDIT_EXTENSIONS)
  if (!files.length) throw new InputError(`没找到 ${AUDIT_EXTENSIONS.join(' / ')} 文件：${root}`)

  const counts = { files: files.length, clean: 0, error: 0, warn: 0, info: 0 }
  const bySeverity = { error: 0, warn: 0, info: 0 }
  const byRule = {}
  const directories = new Map()
  const rows = files.map((file) => {
    const { status, aigc, findings } = scan(file, enabled)
    const relative = relPath(root, file, isFile)
    const directory = auditDirectory(relative)
    const totals = directories.get(directory) ?? { files: 0, clean: 0, error: 0, warn: 0, info: 0 }
    directories.set(directory, totals)
    totals.files++
    if (!findings.length) totals.clean++
    // 每份文件只归入最高严重度一档；规则和级别汇总按 finding 数计。
    const highest = SEVERITIES.findLast((severity) => findings.some((hit) => hit.severity === severity))
    counts[highest ?? 'clean']++
    for (const { id, severity } of findings) {
      bySeverity[severity]++
      totals[severity]++
      byRule[id] = (byRule[id] ?? 0) + 1
    }
    return {
      path: relative, status, aigc,
      findings: findings.filter(({ severity }) => SEVERITIES.indexOf(severity) >= SEVERITIES.indexOf(minSeverity)),
    }
  })
  return {
    schemaVersion: 'audit-2',
    tool: 'aigc_label_audit',
    generatedAt: new Date().toISOString(),
    root: '.',
    mode: isFile ? 'file' : 'directory',
    failOn,
    ok: failOn === 'never' || !SEVERITIES.slice(SEVERITIES.indexOf(failOn)).some((severity) => bySeverity[severity]),
    counts,
    bySeverity,
    byRule,
    byDirectory: Object.fromEntries(directories),
    rules: AUDIT_RULES.map(({ id, severity, title }) => ({ id, severity, title })),
    files: rows,
    boundary: BOUNDARY,
  }
}

const MARKERS = { error: '✗', warn: '!', info: 'i' }
const singleLine = (value) => value.replace(/[\r\n\t]+/g, ' ')
const conclusion = (report) => `${report.ok ? '通过' : '未通过'}（fail-on: ${report.failOn}）`

function formatAuditText(report) {
  const { counts: c, files } = report
  const broken = files.filter(({ status }) => status === STATUS.BROKEN).length
  const lines = [
    `${report.tool} ${report.root}`,
    `${c.files} 个 OOXML 文件 · 合规通过 ${c.clean} · 有 error ${c.error} · 只有 warn ${c.warn} · 只有 info ${c.info} · 读不了 ${broken}`,
    `结论：${conclusion(report)}`,
    '',
  ]
  for (const file of files) {
    lines.push(`  ${singleLine(file.path)}（${file.status}）`)
    for (const hit of file.findings) {
      lines.push(`    ${MARKERS[hit.severity]} ${hit.id} ${hit.title}：${singleLine(hit.detail)}`)
    }
  }
  return [...lines, '', `${BOUNDARY}${FIX}`].join('\n')
}

function mdText(value) {
  return singleLine(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/[\\`*_{}\[\]()#!]/g, '\\$&')
}

function formatAuditMarkdown(report) {
  const { counts, bySeverity } = report
  const lines = [
    '# OOXML 文档合规体检报告', '',
    `- 扫描路径：${mdText(report.root)}`,
    `- 扫描时间：${report.generatedAt}`,
    `- 结论：**${conclusion(report)}**`,
    `- 文件：${counts.files} 份，其中 ${counts.clean} 份没有 finding`, '',
    '## 级别汇总', '',
    '| 级别 | 文件数（按最高级别归类） | Finding 数 |',
    '| --- | ---: | ---: |',
    ...['error', 'warn', 'info'].map((severity) => `| ${severity} | ${counts[severity]} | ${bySeverity[severity]} |`),
    '', '## 规则命中', '',
    '| 规则 | 级别 | 说明 | Finding 数 |',
    '| --- | --- | --- | ---: |',
  ]
  for (const { id, severity, title } of report.rules) {
    if (report.byRule[id]) lines.push(`| ${id} | ${severity} | ${mdCell(mdText(title))} | ${report.byRule[id]} |`)
  }
  if (!Object.keys(report.byRule).length) lines.push('| — | — | 无命中 | 0 |')
  lines.push('', '## 逐文件明细')
  for (const file of report.files) {
    lines.push('', `### ${mdText(file.path)}（${file.status}）`, '')
    if (!file.findings.length) lines.push('没有要列出的 finding。')
    for (const { id, severity, title, detail } of file.findings) {
      lines.push(`- [${severity}] ${id} ${mdText(title)}：${mdText(detail)}`)
    }
  }
  return [...lines, '', '## 边界声明', '', BOUNDARY, FIX].join('\n')
}

export function formatAuditReport(report, format = 'text') {
  if (format === 'json') return JSON.stringify(report, null, 2)
  if (format === 'md') return formatAuditMarkdown(report)
  if (format === 'html') return formatAuditHtml(report, conclusion(report), BOUNDARY, FIX, auditDirectory)
  return formatAuditText(report)
}
