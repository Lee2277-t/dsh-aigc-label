// dsh-aigc-label 核心：OOXML 包的读写、AIGC 隐式标识的写入与查验。
//
// 这个文件只依赖 Node 内置模块，插件入口（index.js）和命令行（cli.mjs）共用同一套实现。
// 拆开的原因：插件入口要 import 宿主的 @deepseek-ai/* 包，没装依赖的环境（CI、测试、
// 命令行）跑不起来；核心逻辑不该被宿主依赖挡住。
//
// 两个刻意的取舍，见 README「两个刻意的取舍」：
//   1. 服务提供者编码不内置，没配置就拒绝写入。
//   2. ReservedCode1/2 留空且不写进 JSON。

import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import crypto from 'node:crypto'

// ---------------------------------------------------------------- 常量

export const CUSTOM_PART = 'docProps/custom.xml'
export const PROPERTY_NAME = 'AIGC'
export const REQUIRED_FIELDS = ['Label', 'ContentProducer', 'ProduceID']
export const DEFAULT_EXTENSIONS = ['.docx', '.xlsx', '.pptx']
export const REPORT_SCHEMA_VERSION = '1.1'
export const STATUS = Object.freeze({
  COMPLETE: 'complete',
  INCOMPLETE: 'incomplete',
  MISSING: 'missing',
  BROKEN: 'broken',
})

const CONTENT_TYPES_PART = '[Content_Types].xml'
const CUSTOM_CT = 'application/vnd.openxmlformats-officedocument.custom-properties+xml'
const CUSTOM_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties'
const FMTID = '{D5CDD505-2E9C-101B-9397-08002B2CF9AE}'
const CUSTOM_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/custom-properties'
const VT_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes'

const SKIP_DIRS = new Set(['node_modules', '.git', '.svn', '__MACOSX'])

// ---------------------------------------------------------------- CRC32 / ZIP

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[i] = c >>> 0
  }
  return t
})()

export function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

export function readZipBuffer(buf) {
  const maxBack = Math.min(buf.length, 66 * 1024)
  let eocd = -1
  for (let i = buf.length - 22; i >= buf.length - maxBack && i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('不是可识别的 ZIP：找不到中央目录')

  const total = buf.readUInt16LE(eocd + 10)
  const cdOffset = buf.readUInt32LE(eocd + 16)
  if (cdOffset === 0xffffffff) throw new Error('不支持 Zip64 的 OOXML 包')

  const entries = []
  let p = cdOffset
  for (let i = 0; i < total; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) break
    const flags = buf.readUInt16LE(p + 8)
    const method = buf.readUInt16LE(p + 10)
    const time = buf.readUInt16LE(p + 12)
    const date = buf.readUInt16LE(p + 14)
    const crc = buf.readUInt32LE(p + 16)
    const compSize = buf.readUInt32LE(p + 20)
    const uncompSize = buf.readUInt32LE(p + 24)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const localOffset = buf.readUInt32LE(p + 42)
    const rawName = buf.subarray(p + 46, p + 46 + nameLen)
    const name = (flags & 0x0800 ? rawName.toString('utf8') : new TextDecoder('utf-8').decode(rawName)).replace(/\\/g, '/')
    entries.push({ name, method, time, date, crc, compSize, uncompSize, localOffset })
    p += 46 + nameLen + extraLen + commentLen
  }
  return { buf, entries }
}

export function readEntryData(buf, entry) {
  const lfh = entry.localOffset
  if (lfh + 30 > buf.length || buf.readUInt32LE(lfh) !== 0x04034b50) {
    throw new Error(`本地文件头损坏：${entry.name}`)
  }
  const nameLen = buf.readUInt16LE(lfh + 26)
  const extraLen = buf.readUInt16LE(lfh + 28)
  const start = lfh + 30 + nameLen + extraLen
  const raw = buf.subarray(start, start + entry.compSize)
  if (entry.method === 0) return Buffer.from(raw)
  if (entry.method === 8) return zlib.inflateRawSync(raw)
  throw new Error(`不支持的压缩方法 ${entry.method}：${entry.name}`)
}

export function writeZip(entries) {
  const parts = []
  const central = []
  let offset = 0

  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8')
    const data = e.data ?? Buffer.alloc(0)
    const method = data.length === 0 ? 0 : 8
    const comp = method === 8 ? zlib.deflateRawSync(data, { level: 6 }) : data
    const crc = crc32(data)
    const flags = 0x0800
    const time = e.time ?? 0
    const date = e.date ?? 0x21

    const lfh = Buffer.alloc(30)
    lfh.writeUInt32LE(0x04034b50, 0)
    lfh.writeUInt16LE(20, 4)
    lfh.writeUInt16LE(flags, 6)
    lfh.writeUInt16LE(method, 8)
    lfh.writeUInt16LE(time, 10)
    lfh.writeUInt16LE(date, 12)
    lfh.writeUInt32LE(crc, 14)
    lfh.writeUInt32LE(comp.length, 18)
    lfh.writeUInt32LE(data.length, 22)
    lfh.writeUInt16LE(nameBuf.length, 26)
    lfh.writeUInt16LE(0, 28)

    parts.push(lfh, nameBuf, comp)
    central.push({ nameBuf, method, time, date, crc, compSize: comp.length, uncompSize: data.length, offset })
    offset += 30 + nameBuf.length + comp.length
  }

  const cdStart = offset
  for (const c of central) {
    const h = Buffer.alloc(46)
    h.writeUInt32LE(0x02014b50, 0)
    h.writeUInt16LE(20, 4)
    h.writeUInt16LE(20, 6)
    h.writeUInt16LE(0x0800, 8)
    h.writeUInt16LE(c.method, 10)
    h.writeUInt16LE(c.time, 12)
    h.writeUInt16LE(c.date, 14)
    h.writeUInt32LE(c.crc, 16)
    h.writeUInt32LE(c.compSize, 20)
    h.writeUInt32LE(c.uncompSize, 24)
    h.writeUInt16LE(c.nameBuf.length, 28)
    h.writeUInt16LE(0, 30)
    h.writeUInt16LE(0, 32)
    h.writeUInt16LE(0, 34)
    h.writeUInt16LE(0, 36)
    h.writeUInt32LE(0, 38)
    h.writeUInt32LE(c.offset, 42)
    parts.push(h, c.nameBuf)
    offset += 46 + c.nameBuf.length
  }

  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(central.length, 8)
  eocd.writeUInt16LE(central.length, 10)
  eocd.writeUInt32LE(offset - cdStart, 12)
  eocd.writeUInt32LE(cdStart, 16)
  eocd.writeUInt16LE(0, 20)
  parts.push(eocd)

  return Buffer.concat(parts)
}

// ---------------------------------------------------------------- XML 改写

function escapeXml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function unescapeXml(s) {
  return String(s)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

function newCustomXml(payload, prefix = '', vtPrefix = 'vt') {
  const p = prefix ? `${prefix}:` : ''
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n' +
    `<${p}Properties xmlns${prefix ? ':' + prefix : ''}="${CUSTOM_NS}" xmlns:${vtPrefix}="${VT_NS}">` +
    `<${p}property fmtid="${FMTID}" pid="2" name="${PROPERTY_NAME}">` +
    `<${vtPrefix}:lpwstr>${escapeXml(payload)}</${vtPrefix}:lpwstr>` +
    `</${p}property></${p}Properties>`
  )
}

// 在既有 custom.xml 上写入/替换 AIGC 属性，不碰其他自定义属性
export function upsertCustomXml(existing, payload) {
  if (!existing) return newCustomXml(payload)

  const text = existing.toString('utf8')
  const rootMatch = text.match(/<([A-Za-z0-9_]+:)?Properties[\s>]/)
  if (!rootMatch) throw new Error('custom.xml 结构无法识别')
  const prefix = rootMatch[1] ? rootMatch[1].slice(0, -1) : ''
  const p = prefix ? `${prefix}:` : ''
  const vtMatch = text.match(/xmlns:([A-Za-z0-9_]+)="[^"]*docPropsVTypes"/)
  const vtPrefix = vtMatch ? vtMatch[1] : 'vt'

  // 去掉同名的旧属性（自闭合与成对两种写法）
  let out = text.replace(
    new RegExp(`<${p}property\\b[^>]*name="${PROPERTY_NAME}"[^>]*/>`, 'g'),
    '',
  )
  out = out.replace(
    new RegExp(`<${p}property\\b[^>]*name="${PROPERTY_NAME}"[^>]*>[\\s\\S]*?</${p}property>`, 'g'),
    '',
  )

  const pids = [...out.matchAll(/\bpid="(\d+)"/g)].map((m) => Number(m[1]))
  const pid = Math.max(1, ...pids) + 1

  const prop =
    `<${p}property fmtid="${FMTID}" pid="${pid}" name="${PROPERTY_NAME}">` +
    `<${vtPrefix}:lpwstr>${escapeXml(payload)}</${vtPrefix}:lpwstr>` +
    `</${p}property>`

  const closeMatch = out.match(new RegExp(`</${p}Properties>`))
  if (!closeMatch) throw new Error('custom.xml 缺少 </Properties>')
  return out.replace(closeMatch[0], prop + closeMatch[0])
}

function ensureContentType(xml) {
  const text = xml.toString('utf8')
  if (text.includes(`PartName="/${CUSTOM_PART}"`)) return xml
  const override = `<Override PartName="/${CUSTOM_PART}" ContentType="${CUSTOM_CT}"/>`
  if (!text.includes('</Types>')) return xml
  return Buffer.from(text.replace('</Types>', override + '</Types>'), 'utf8')
}

function ensureRels(xml) {
  const text = xml.toString('utf8')
  if (/Target="\/?docProps\/custom\.xml"/.test(text)) return xml
  const ids = new Set([...text.matchAll(/\bId="([^"]+)"/g)].map((m) => m[1]))
  let n = 1
  while (ids.has(`rId${n}`)) n++
  const rel = `<Relationship Id="rId${n}" Type="${CUSTOM_REL}" Target="${CUSTOM_PART}"/>`
  if (!text.includes('</Relationships>')) return xml
  return Buffer.from(text.replace('</Relationships>', rel + '</Relationships>'), 'utf8')
}

// ---------------------------------------------------------------- 标识逻辑

export function buildPayload({ producer, produceId, label = '1' }) {
  // 字段集合与顺序按规范；ContentPropagator/PropagateID 在生产者角色下镜像生产者。
  // ReservedCode1/2 留空即不写入 JSON（空值省略规则）。
  const pid = produceId || crypto.randomBytes(16).toString('hex')
  const fields = [
    ['Label', label],
    ['ContentProducer', producer],
    ['ProduceID', pid],
    ['ContentPropagator', producer],
    ['PropagateID', pid],
  ]
  return JSON.stringify(Object.fromEntries(fields.filter(([, v]) => v !== '')))
}

export function readLabel(names, read) {
  const info = {
    label: null,
    reason: null,
    customPartPresent: false,
    propertyFound: false,
    valueType: null,
  }
  if (!names.includes(CUSTOM_PART)) return { ...info, reason: 'no custom.xml' }
  info.customPartPresent = true

  let xml
  try {
    xml = read(CUSTOM_PART).toString('utf8')
  } catch (e) {
    return { ...info, reason: `读不到 custom.xml：${e.message}` }
  }
  const m = xml.match(
    new RegExp(`<(?:[A-Za-z0-9_]+:)?property\\b[^>]*name="${PROPERTY_NAME}"[^>]*>([\\s\\S]*?)</(?:[A-Za-z0-9_]+:)?property>`),
  )
  if (!m) return { ...info, reason: 'custom.xml 里没有 AIGC 属性' }
  info.propertyFound = true

  const inner = m[1]
  const typeMatch = inner.match(/<([A-Za-z0-9_]+:)?([A-Za-z0-9_]+)\b/)
  info.valueType = typeMatch ? typeMatch[2] : null
  const vt = inner.match(/<(?:[A-Za-z0-9_]+:)?lpwstr[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?lpwstr>/)
  if (!vt) return { ...info, reason: 'AIGC 属性不是字符串类型' }
  return { ...info, label: unescapeXml(vt[1]), reason: null }
}

export function inspectLabel(label) {
  if (!label) return { complete: false, missing: ['Label', 'ContentProducer', 'ProduceID'], parsed: null }
  let data
  try {
    data = JSON.parse(label)
  } catch {
    return { complete: false, missing: ['(不是合法 JSON)'], parsed: null }
  }
  const missing = REQUIRED_FIELDS.filter((k) => !data?.[k])
  return { complete: missing.length === 0, missing, parsed: data }
}

// ---------------------------------------------------------------- 包读写

export function loadPackage(file) {
  const buf = fs.readFileSync(file)
  const { entries } = readZipBuffer(buf)
  const map = new Map()
  for (const e of entries) {
    if (e.name.endsWith('/')) continue
    map.set(e.name, readEntryData(buf, e))
  }
  if (!map.has(CONTENT_TYPES_PART)) throw new Error('不是 OOXML 包：缺少 [Content_Types].xml')
  return { entries, map }
}

export function stampPackage(file, payload) {
  const { entries, map } = loadPackage(file)
  const next = new Map(map)

  const existing = map.get(CUSTOM_PART)
  next.set(CUSTOM_PART, Buffer.from(upsertCustomXml(existing, payload), 'utf8'))

  const ct = map.get(CONTENT_TYPES_PART)
  if (ct) next.set(CONTENT_TYPES_PART, ensureContentType(ct))

  const rels = map.get('_rels/.rels')
  if (rels) next.set('_rels/.rels', ensureRels(rels))

  // 保持原顺序，新部件追加在末尾
  const order = entries.map((e) => e.name)
  const rebuilt = []
  for (const name of order) {
    if (!next.has(name)) continue
    const meta = entries.find((e) => e.name === name)
    rebuilt.push({ name, data: next.get(name), time: meta?.time, date: meta?.date })
  }
  for (const [name, data] of next) {
    if (!order.includes(name)) rebuilt.push({ name, data })
  }

  const out = writeZip(rebuilt)
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.aigc-tmp`)
  fs.writeFileSync(tmp, out)
  fs.renameSync(tmp, file)
}

// ---------------------------------------------------------------- 遍历

export function walk(root, extensions = DEFAULT_EXTENSIONS) {
  const out = []
  const visited = new Set()
  const visit = (dir) => {
    let real
    try {
      real = fs.realpathSync(dir)
    } catch {
      return
    }
    if (visited.has(real)) return
    visited.add(real)
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (e.isSymbolicLink()) continue
      const full = path.join(dir, e.name)
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue
        visit(full)
        continue
      }
      if (extensions.includes(path.extname(e.name).toLowerCase())) out.push(full)
    }
  }
  visit(root)
  return out.sort()
}

export function resolveInput(raw) {
  if (!raw) return { error: 'ERROR: path is required.' }
  const home = process.env.USERPROFILE ?? process.env.HOME ?? ''
  const p = path.resolve(String(raw).replace(/^~/, home))
  if (!fs.existsSync(p)) return { error: `ERROR: 路径不存在: ${p}` }
  return { p, isFile: fs.statSync(p).isFile() }
}

export function relPath(root, file, isFile) {
  return isFile ? path.basename(file) : path.relative(root, file).split(path.sep).join('/')
}

// ---------------------------------------------------------------- 检查报告

// 用法 / 输入错误：CLI 用退出码 2 区分「扫到了问题」和「命令用错了」。
export class InputError extends Error {
  constructor(message) {
    super(message)
    this.name = 'InputError'
  }
}

export function inspectPackageLabel(pkg) {
  const info = readLabel([...pkg.map.keys()], (n) => pkg.map.get(n))
  const inspected = inspectLabel(info.label)
  const status = inspected.complete ? STATUS.COMPLETE : info.label ? STATUS.INCOMPLETE : STATUS.MISSING
  return { info, inspected, status }
}

export function buildReport({ root, isFile, files }) {
  const counts = { total: files.length, complete: 0, incomplete: 0, missing: 0, broken: 0 }
  const rows = []

  for (const file of files) {
    const rel = relPath(root, file, isFile)
    let pkg
    try {
      pkg = loadPackage(file)
    } catch (e) {
      counts.broken++
      rows.push({
        path: rel,
        status: STATUS.BROKEN,
        label: null,
        parsed: null,
        missing: [],
        reason: e.message,
        evidence: {
          customPart: CUSTOM_PART,
          customPartPresent: false,
          property: PROPERTY_NAME,
          propertyPresent: false,
          valueType: null,
          fields: null,
        },
      })
      continue
    }

    const { info, inspected, status } = inspectPackageLabel(pkg)
    counts[status]++

    rows.push({
      path: rel,
      status,
      label: info.label ?? null,
      parsed: inspected.parsed ?? null,
      missing: inspected.missing ?? [],
      reason: info.reason ?? null,
      evidence: {
        customPart: CUSTOM_PART,
        customPartPresent: info.customPartPresent,
        property: PROPERTY_NAME,
        propertyPresent: info.propertyFound,
        valueType: info.valueType,
        fields: inspected.parsed ? Object.keys(inspected.parsed) : null,
      },
    })
  }

  const ok = counts.incomplete === 0 && counts.missing === 0 && counts.broken === 0
  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    tool: 'aigc_label_check',
    generatedAt: new Date().toISOString(),
    root,
    mode: isFile ? 'file' : 'directory',
    ok,
    counts,
    criteria: {
      requiredFields: REQUIRED_FIELDS,
      complete: 'Label、ContentProducer、ProduceID 三项非空',
      reservedCode: {
        required: false,
        note: 'ReservedCode1/2 不算缺项：官方算法要接入单发放的私钥，本地链路算不出可验签的值；若检测侧按四项判，本地产物会被判为不完整。',
      },
      ooxml: '可读 OOXML = ZIP 且含 [Content_Types].xml；否则归为 broken（读不了）。',
    },
    files: rows,
  }
}

// 扫目录 / 单文件并返回机器可读报告。输入问题抛 InputError，供 CLI 映射到退出码 2。
export function checkPath(raw, { extensions = DEFAULT_EXTENSIONS } = {}) {
  const input = resolveInput(raw)
  if (input.error) throw new InputError(input.error.replace(/^ERROR: /, ''))
  const files = input.isFile ? [input.p] : walk(input.p, extensions)
  if (files.length === 0) throw new InputError(`没找到 ${extensions.join(' / ')} 文件：${input.p}`)
  return buildReport({ root: input.p, isFile: input.isFile, files })
}

export function formatTextReport(report) {
  const c = report.counts
  const lines = []
  lines.push(`aigc_label_check ${report.root}`)
  lines.push(
    `${c.total} 个 OOXML 文件 · 带完整标识 ${c.complete} · 不完整 ${c.incomplete} · 无标识 ${c.missing}${c.broken ? ` · 读不了 ${c.broken}` : ''}`,
  )
  lines.push('')
  if (c.complete + c.incomplete + c.broken > 0) {
    lines.push('## 明细')
    for (const f of report.files) {
      if (f.status === STATUS.COMPLETE) lines.push(`  ✓ ${f.path} — ${f.parsed.ContentProducer} · ${f.parsed.ProduceID}`)
      else if (f.status === STATUS.INCOMPLETE) lines.push(`  ~ ${f.path} — 有标识但缺字段：${f.missing.join(', ')}`)
      else if (f.status === STATUS.BROKEN) lines.push(`  ✗ ${f.path} — 不是可读的 OOXML 包（${f.reason}）`)
    }
    lines.push('')
  }
  if (c.missing > 0 && c.complete + c.incomplete < c.total) {
    lines.push(`## 没有标识的 ${c.missing} 个`)
    lines.push('  未逐条列出；需要清单就去掉已打标的文件再查一次，或直接看目录。')
    lines.push('')
  }
  lines.push('## 判定口径')
  lines.push('  完整 = Label + ContentProducer + ProduceID 三项非空。')
  lines.push('  ReservedCode1/2 不算缺项：官方算法要接入单发放的私钥，本地链路算不出可验签的值，')
  lines.push('  留空比填一个本地随机值更诚实。若检测侧按四项判，本地产物会被判为不完整。')
  return lines.join('\n')
}

// ---------------------------------------------------------------- Markdown 报告

export function mdCell(value) {
  const s = value === null || value === undefined ? '' : String(value)
  return s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim() || '—'
}

const STATUS_LABELS = {
  [STATUS.COMPLETE]: 'complete（完整）',
  [STATUS.INCOMPLETE]: 'incomplete（不完整）',
  [STATUS.MISSING]: 'missing（无标识）',
  [STATUS.BROKEN]: 'broken（读不了）',
}

function mdEvidence(file) {
  if (file.status === STATUS.BROKEN) return `不是可读的 OOXML 包：${file.reason ?? '未知原因'}`
  const e = file.evidence ?? {}
  if (!e.customPartPresent) return '包内没有 docProps/custom.xml'
  if (!e.propertyPresent) return 'custom.xml 里没有 AIGC 属性'
  if (file.status === STATUS.MISSING) return `AIGC 属性存在，但值类型不是字符串（${e.valueType ?? '未知类型'}）`
  const fields = Array.isArray(e.fields) ? e.fields.length : 0
  return `AIGC 属性存在（${e.valueType ?? '未知类型'}）；字段 ${fields} 个`
}

// 合规 / 交付记录里可直接粘贴的 Markdown 报告。CLI 与插件侧共用，避免两边文案分叉。
export function formatMarkdownReport(report) {
  const c = report.counts
  const issues = c.incomplete + c.missing + c.broken
  const lines = []
  lines.push('# AIGC 隐式标识检查报告')
  lines.push('')
  lines.push(`- 扫描路径：${report.root}`)
  lines.push(`- 扫描时间：${report.generatedAt}`)
  lines.push(`- 检查模式：${report.mode === 'file' ? '单文件' : '目录（递归 .docx / .xlsx / .pptx）'}`)
  lines.push(
    `- 结论：${report.ok ? '**通过**（全部文件带完整标识）' : `**不通过**（${issues} 个文件待处理）`}`,
  )
  lines.push('')
  lines.push('## 汇总')
  lines.push('')
  lines.push('| total | complete | incomplete | missing | broken |')
  lines.push('| ---: | ---: | ---: | ---: | ---: |')
  lines.push(`| ${c.total} | ${c.complete} | ${c.incomplete} | ${c.missing} | ${c.broken} |`)
  lines.push('')
  lines.push('## 逐文件明细')
  lines.push('')
  lines.push('| 文件 | 状态 | 缺失字段 | 依据 |')
  lines.push('| --- | --- | --- | --- |')
  for (const f of report.files) {
    const missing = Array.isArray(f.missing) && f.missing.length > 0 ? f.missing.join(', ') : '—'
    lines.push(
      `| ${mdCell(f.path)} | ${STATUS_LABELS[f.status] ?? f.status} | ${mdCell(missing)} | ${mdCell(mdEvidence(f))} |`,
    )
  }
  lines.push('')
  lines.push('## 判定口径')
  lines.push('')
  lines.push('- 完整 = `Label` + `ContentProducer` + `ProduceID` 三项非空。')
  lines.push(
    '- `complete`：三项齐全；`incomplete`：有 AIGC 属性但 JSON 非法或缺字段；`missing`：没有 custom.xml、没有 AIGC 属性或值不是字符串；`broken`：不是可读的 OOXML 包。',
  )
  lines.push('')
  lines.push('## 边界声明')
  lines.push('')
  lines.push('- 本报告只检查 OOXML 包内 `docProps/custom.xml` 的 AIGC 隐式标识，不判断服务提供者编码是否属于你这条链路。')
  lines.push(
    '- `ReservedCode1/2` 不算缺项：官方算法需要接入单发放的私钥，本地链路算不出可验签的预留码。**本工具不保证检测侧认可这份标识**；若检测侧按四项齐全判定，本地产物可能被判为不完整。',
  )
  lines.push('- 不包含显式标识（面向用户的可见提示）；按规范，隐式标识不替代显式标识。')
  lines.push('')
  lines.push(`> 由 dsh-aigc-label 生成 · report schema ${report.schemaVersion ?? REPORT_SCHEMA_VERSION} · ${report.generatedAt}`)
  return lines.join('\n')
}

// 写入结果也给一份 Markdown，便于把「改了什么」贴进交付记录。
export function formatMarkdownWriteReport(report) {
  const c = report.counts
  const failed = report.failed ?? []
  const lines = []
  lines.push('# AIGC 隐式标识写入报告')
  lines.push('')
  lines.push(`- 扫描路径：${report.root}`)
  lines.push(`- 写入时间：${report.generatedAt}`)
  lines.push(`- 模式：${report.dryRun ? 'dry run（演练，未改动文件）' : '写入'}`)
  lines.push(`- 结论：${report.ok ? '**成功**' : `**有失败**（${failed.length} 个文件）`}`)
  lines.push(`- 写入内容：\`${report.payload}\``)
  lines.push('')
  lines.push('## 汇总')
  lines.push('')
  lines.push('| total | written | failed |')
  lines.push('| ---: | ---: | ---: |')
  lines.push(`| ${c.total} | ${c.written} | ${c.failed} |`)
  if (report.dryRun) lines.push('', `dry run：未改动任何文件，计划处理 ${c.total} 个。`)
  lines.push('')
  lines.push('## 逐文件明细')
  lines.push('')
  lines.push('| 文件 | 状态 | 原因 |')
  lines.push('| --- | --- | --- |')
  const labels = { planned: 'planned（计划）', written: 'written（已写入）' }
  for (const f of report.files) {
    const reason = f.status === 'planned' ? 'dry run，未改动' : '写入并读回一致'
    lines.push(`| ${mdCell(f.path)} | ${labels[f.status] ?? f.status} | ${mdCell(reason)} |`)
  }
  for (const f of failed) lines.push(`| ${mdCell(f.path)} | failed（失败） | ${mdCell(f.reason)} |`)
  lines.push('')
  lines.push('## 边界声明')
  lines.push('')
  lines.push('- `ReservedCode1/2` 不写入：官方算法需要接入单发放的私钥，本地链路算不出可验签的预留码；本工具不保证检测侧认可这份标识。')
  lines.push('- 不包含显式标识（面向用户的可见提示）；按规范，隐式标识不替代显式标识。')
  lines.push('- 请人工确认服务提供者编码是你这条链路该用的那个（云端与本地包各一个，不通用）。')
  lines.push('')
  lines.push(`> 由 dsh-aigc-label 生成 · report schema ${report.schemaVersion ?? REPORT_SCHEMA_VERSION} · ${report.generatedAt}`)
  return lines.join('\n')
}

// 插件与 CLI 共用的格式分发：text / json / md。
export function formatCheckReport(report, format = 'text') {
  const f = String(format ?? 'text').toLowerCase()
  if (f === 'json') return JSON.stringify(report, null, 2)
  if (f === 'md') return formatMarkdownReport(report)
  if (f === 'text') return formatTextReport(report)
  throw new InputError('report 只能是 text、json 或 md。')
}

// ---------------------------------------------------------------- 写入

export function stampFiles({ root, isFile, files, payload }) {
  const written = []
  const failed = []
  for (const file of files) {
    const rel = relPath(root, file, isFile)
    try {
      stampPackage(file, payload)
      // 读回校验：写完必须能原样读出来
      const back = loadPackage(file)
      const { label: backLabel } = readLabel([...back.map.keys()], (n) => back.map.get(n))
      if (backLabel !== payload) {
        failed.push({ path: rel, reason: `读回不一致：${backLabel ?? '(空)'}` })
        continue
      }
      written.push({ path: rel, label: backLabel })
    } catch (e) {
      failed.push({ path: rel, reason: e.message })
    }
  }
  return { written, failed }
}

export function formatWriteText({ root, payload, dryRun, fileList, written = [], failed = [] }) {
  const lines = [`aigc_label_write ${root}`, `payload: ${payload}`]
  if (dryRun) {
    lines.push('')
    lines.push(`dry run：将处理 ${fileList.length} 个文件，未改动任何内容。`)
    for (const f of fileList.slice(0, 30)) lines.push(`  ${f}`)
    if (fileList.length > 30) lines.push(`  … 另 ${fileList.length - 30} 个`)
    return lines.join('\n')
  }
  lines.push('')
  lines.push(`已写入 ${written.length} 个${failed.length ? `，失败 ${failed.length} 个` : ''}`)
  for (const f of failed) lines.push(`  ✗ ${f.path} — ${f.reason}`)
  lines.push('')
  lines.push('## 还要人工确认的')
  lines.push('  · 显式标识：按规范，面向用户的界面或内容本身还要有可见提示，隐式标识不替代它')
  lines.push('  · 编码是否是你这条链路该用的那个（云端与本地包各一个，不通用）')
  lines.push('  · 真实检测侧是否认这份标识（本地算不出可验签的 ReservedCode）')
  return lines.join('\n')
}

// 一次写入的机器可读结果，供 CLI --report json 使用。
export function buildWriteReport({ root, isFile, dryRun, payload, fileList, written = [], failed = [] }) {
  const ok = dryRun || failed.length === 0
  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    tool: 'aigc_label_write',
    generatedAt: new Date().toISOString(),
    root,
    mode: isFile ? 'file' : 'directory',
    dryRun: Boolean(dryRun),
    ok,
    payload,
    counts: {
      total: fileList.length,
      written: dryRun ? 0 : written.length,
      failed: dryRun ? 0 : failed.length,
    },
    files: dryRun ? fileList.map((p) => ({ path: p, status: 'planned' })) : written.map((w) => ({ path: w.path, status: 'written' })),
    written: dryRun ? [] : written,
    failed: dryRun ? [] : failed,
  }
}
