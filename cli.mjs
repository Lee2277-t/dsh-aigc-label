#!/usr/bin/env node
// dsh-aigc-label 命令行入口：给 CI / 合规流水线用的 check、write 与 audit。
// CLI 与插件共用 lib/ 中的判定与报告逻辑。
//
// 退出码：
//   0  全部带完整标识（write：全部写入并读回一致）
//   1  存在无标识 / 不完整 / 读不了的文件（check），或有文件写入失败（write）
//      audit 发现达到 fail-on 阈值的问题时也返回 1
//   2  用法错误、路径不存在、没有可处理的文件
//
// 用法：
//   node cli.mjs check <文件或目录> [--report text|json|md|<报告路径>] [--report-json <路径>] [--no-fail]
//   node cli.mjs write <文件或目录> --producer <27 位编码> [--produce-id <id>] [--label 1|2|3]
//                                  [--dry-run] [--report text|json|md|<报告路径>] [--report-json <路径>]

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import {
  DEFAULT_EXTENSIONS,
  InputError,
  buildPayload,
  buildWriteReport,
  checkPath,
  formatMarkdownReport,
  formatMarkdownWriteReport,
  formatTextReport,
  formatWriteText,
  relPath,
  resolveInput,
  stampFiles,
  walk,
} from './lib/core.js'
import { auditPath, formatAuditReport } from './lib/audit.js'

const EXIT_OK = 0
const EXIT_ISSUES = 1
const EXIT_USAGE = 2

const AUDIT_FLAGS = ['fail-on', 'min-severity', 'rules', 'ignore', 'strict']
const AUDIT_REPORT_FORMATS = ['text', 'json', 'md', 'html']
const VALUE_FLAGS = new Set(['report', 'report-json', 'producer', 'produce-id', 'label'])
const BOOLEAN_FLAGS = new Set(['help', 'version', 'no-fail', 'dry-run'])

function readVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8'))
    return pkg.version
  } catch {
    return 'unknown'
  }
}

function parseArgs(argv) {
  const positional = []
  const flags = Object.create(null)
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--') {
      positional.push(...argv.slice(i + 1))
      break
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=')
      if (eq > 2) {
        flags[a.slice(2, eq)] = a.slice(eq + 1)
        continue
      }
      const key = a.slice(2)
      const isAuditFlag = positional[0] === 'audit' && AUDIT_FLAGS.includes(key)
      if (!isAuditFlag && !VALUE_FLAGS.has(key) && !BOOLEAN_FLAGS.has(key)) throw new InputError(`未知选项：--${key}`)
      if (VALUE_FLAGS.has(key) || (isAuditFlag && key !== 'strict')) {
        const v = argv[i + 1]
        if (v === undefined || v === '' || v.startsWith('--')) throw new InputError(`--${key} 需要一个值`)
        flags[key] = v
        i++
        continue
      }
      flags[key] = true
      continue
    }
    if (a.startsWith('-') && a !== '-') throw new InputError(`未知选项：${a}`)
    positional.push(a)
  }
  return { positional, flags }
}

function printHelp() {
  process.stdout.write(
    [
      `dsh-aigc-label ${readVersion()}`,
      '',
      '用法：',
      '  aigc-label check <文件或目录> [--report text|json|md|<报告路径>] [--report-json <路径>] [--no-fail]',
      '  aigc-label write <文件或目录> --producer <27 位编码> [--produce-id <id>] [--label 1|2|3]',
      '                                [--dry-run] [--report text|json|md|<报告路径>] [--report-json <路径>]',
      '  aigc-label audit <文件或目录> [--report text|json|md|html|<报告路径>] [--report-json <路径>]',
      '                               [--fail-on error|warn|info|never] [--strict] [--min-severity info|warn|error]',
      '                               [--rules META-001,CMT-001] [--ignore SIG-001] [--no-fail]',
      '',
      '选项：',
      '  --report json       把机器可读 JSON 报告打到 stdout（不再打印人读摘要）',
      '  --report md         把 Markdown 报告打到 stdout（可直接贴进合规 / 交付记录）',
      '  --report html       audit 输出离线 HTML 到 stdout',
      '  --report <路径>     .md 写 Markdown；audit 的 .html 写 HTML；其余写 JSON。stdout 仍打印人读摘要',
      '  --report-json <路径> 额外写一份 JSON 报告（不改变 stdout 的格式），供 CI 解析计数',
      '  --no-fail           check / audit 发现问题也返回 0（报告里的 ok 如实记录）',
      '  --strict            audit 在 warn 及以上级别失败（默认阈值为 error）',
      '  --dry-run           write 只报告将处理的文件，不改动任何内容',
      '  --help / --version',
      '',
      '退出码：',
      '  0  全部带完整标识；1  有无标识 / 不完整 / 读不了；2  用法或路径错误',
      '',
      '示例：',
      '  node cli.mjs check D:\\deliverables',
      '  node cli.mjs check D:\\deliverables --report json > report.json',
      '  node cli.mjs check D:\\deliverables --report md > report.md',
      '  node cli.mjs check D:\\deliverables --report report.json',
      '  node cli.mjs check examples\\samples --report md',
      '  node cli.mjs write D:\\deliverables --producer 123456789012345678901234567 --dry-run',
    ].join('\n') + '\n',
  )
}

function writeReportFile(target, content) {
  const out = path.resolve(String(target))
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, `${content}\n`, 'utf8')
  return out
}

// 输出报告：
//   --report json / md / html（audit）→ stdout 只有对应格式
//   --report <路径>      → 按扩展名写报告，stdout 保留人读摘要
//   --report-json <路径> → 额外写一份 JSON，不改 stdout（给 CI 解析计数用）
function emit({ report, text, markdown, html, flags }) {
  const sidecar = flags['report-json']
  if (sidecar) writeReportFile(sidecar, JSON.stringify(report, null, 2))

  const target = flags.report
  if (!target) {
    process.stdout.write(`${text}\n`)
    return
  }
  const format = String(target).toLowerCase()
  if (format === 'json') {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n')
    return
  }
  if (format === 'md') {
    process.stdout.write(`${markdown}\n`)
    return
  }
  if (html && format === 'html') {
    process.stdout.write(`${html()}\n`)
    return
  }
  if (format === 'text') {
    process.stdout.write(`${text}\n`)
    return
  }

  const out = path.resolve(String(target))
  const isMarkdown = /\.md$/i.test(out)
  const isHtml = html && /\.html$/i.test(out)
  const label = isHtml ? 'HTML' : isMarkdown ? 'Markdown' : 'JSON'
  writeReportFile(out, isHtml ? html() : isMarkdown ? markdown : JSON.stringify(report, null, 2))
  const relative = html ? path.relative(process.cwd(), out) : out
  process.stdout.write(`${text}\n\n${label} 报告已写入：${html && path.isAbsolute(relative) ? path.basename(out) : relative}\n`)
}

function cmdCheck(positional, flags) {
  const target = positional[1]
  if (!target) throw new InputError('check 需要一个文件或目录：aigc-label check <文件或目录> [--report json|md]')
  const report = checkPath(target, { extensions: DEFAULT_EXTENSIONS })
  emit({ report, text: formatTextReport(report), markdown: formatMarkdownReport(report), flags })
  return report.ok || flags['no-fail'] ? EXIT_OK : EXIT_ISSUES
}

function guardAuditReportTargets(report, flags, raw) {
  const targets = [flags['report-json']]
  if (flags.report && !AUDIT_REPORT_FORMATS.includes(flags.report.toLowerCase())) targets.push(flags.report)
  if (!targets.some(Boolean)) return
  // 报告根路径供分享，防覆盖检查仍需使用实际扫描路径。
  const { p: root, error } = resolveInput(raw)
  if (error) throw new InputError('扫描路径已变化，请确认后重新运行 audit。')
  const inputs = report.mode === 'file' ? [root] : report.files.map((file) => path.join(root, file.path))
  for (const target of targets.filter(Boolean)) {
    const out = path.resolve(target)
    const current = fs.statSync(out, { bigint: true, throwIfNoEntry: false })
    // 报告路径也可能通过符号链接或硬链接指向扫描件。
    const overlaps = inputs.some((file) => {
      if (out === file) return true
      if (!current) return false
      const input = fs.statSync(file, { bigint: true, throwIfNoEntry: false })
      return input?.dev === current.dev && input.ino === current.ino
    })
    if (overlaps) throw new InputError(`报告路径指向待扫描文件，请换一个报告路径：${out}`)
  }
}

function cmdAudit(positional, flags) {
  if (positional.length !== 2) throw new InputError('audit 需要一个文件或目录：aigc-label audit <文件或目录>')
  const allowed = ['report', 'report-json', 'no-fail', ...AUDIT_FLAGS]
  for (const [key, value] of Object.entries(flags)) {
    if (!allowed.includes(key)) throw new InputError(`audit 未知选项：--${key}`)
    if (key === 'strict' || key === 'no-fail') {
      if (value !== true) throw new InputError(`--${key} 无需附带值`)
    } else if (!value) {
      throw new InputError(`--${key} 需要一个值`)
    }
  }
  const report = auditPath(positional[1], {
    failOn: flags['fail-on'],
    strict: flags.strict,
    minSeverity: flags['min-severity'],
    rules: flags.rules,
    ignore: flags.ignore,
  })
  try {
    guardAuditReportTargets(report, flags, positional[1])
    emit({
      report, flags, text: formatAuditReport(report), markdown: formatAuditReport(report, 'md'),
      html: () => formatAuditReport(report, 'html'),
    })
  } catch (e) {
    if (e.path && e.code) throw new InputError(`无法写入报告（${e.code}）：${e.path}。请确认报告路径可写或换一个路径。`)
    throw e
  }
  return report.ok || flags['no-fail'] ? EXIT_OK : EXIT_ISSUES
}

function cmdWrite(positional, flags) {
  const target = positional[1]
  if (!target) {
    throw new InputError('write 需要一个文件或目录：aigc-label write <文件或目录> --producer <27 位编码>')
  }

  const producer = String(flags.producer ?? process.env.AIGC_CONTENT_PRODUCER ?? '').trim()
  if (!producer) {
    throw new InputError('缺少 --producer（27 位内容制作编号）；也可以设置环境变量 AIGC_CONTENT_PRODUCER。')
  }
  if (producer.length !== 27) throw new InputError(`编码长度是 ${producer.length}，规范要求 27 位。请核对接入单。`)

  const label = String(flags.label ?? '1')
  if (!['1', '2', '3'].includes(label)) throw new InputError('--label 只能是 1（属于）、2（可能为）、3（疑似为）。')

  const input = resolveInput(target)
  if (input.error) throw new InputError(input.error.replace(/^ERROR: /, ''))
  const files = input.isFile ? [input.p] : walk(input.p, DEFAULT_EXTENSIONS)
  if (files.length === 0) throw new InputError(`没找到 ${DEFAULT_EXTENSIONS.join(' / ')} 文件：${input.p}`)

  const produceId = flags['produce-id'] ? String(flags['produce-id']) : crypto.randomBytes(16).toString('hex')
  const payload = buildPayload({ producer, produceId, label })
  const fileList = files.map((f) => relPath(input.p, f, input.isFile))

  if (flags['dry-run']) {
    const report = buildWriteReport({ root: input.p, isFile: input.isFile, dryRun: true, payload, fileList })
    emit({
      report,
      text: formatWriteText({ root: input.p, payload, dryRun: true, fileList }),
      markdown: formatMarkdownWriteReport(report),
      flags,
    })
    return EXIT_OK
  }

  const { written, failed } = stampFiles({ root: input.p, isFile: input.isFile, files, payload })
  const report = buildWriteReport({ root: input.p, isFile: input.isFile, dryRun: false, payload, fileList, written, failed })
  emit({
    report,
    text: formatWriteText({ root: input.p, payload, dryRun: false, fileList, written, failed }),
    markdown: formatMarkdownWriteReport(report),
    flags,
  })
  return failed.length === 0 ? EXIT_OK : EXIT_ISSUES
}

function main(argv) {
  const { positional, flags } = parseArgs(argv)
  if (flags.help) {
    printHelp()
    return EXIT_OK
  }
  if (flags.version) {
    process.stdout.write(`${readVersion()}\n`)
    return EXIT_OK
  }
  if (positional.length === 0) {
    printHelp()
    return EXIT_USAGE
  }

  const cmd = positional[0]
  if (cmd === 'check') return cmdCheck(positional, flags)
  if (cmd === 'write') return cmdWrite(positional, flags)
  if (cmd === 'audit') return cmdAudit(positional, flags)
  throw new InputError(`未知子命令：${cmd}（支持 check / write / audit）`)
}

try {
  process.exitCode = main(process.argv.slice(2))
} catch (e) {
  if (e instanceof InputError) {
    process.stderr.write(`ERROR: ${e.message}\n`)
    process.exitCode = EXIT_USAGE
  } else {
    process.stderr.write(`ERROR: ${e?.stack ?? e}\n`)
    process.exitCode = EXIT_ISSUES
  }
}
