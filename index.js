// dsh-aigc-label —— 给 Office 产物写入 / 查验 AIGC 隐式标识。
//
// 国内对人工智能生成合成内容有标识要求（GB 45438-2025 /《人工智能生成合成内容标识办法》）。
// 隐式标识的载体是 OOXML 包里的 `docProps/custom.xml`，一条名为 AIGC 的自定义属性，
// 值是紧凑 JSON。Office 打开文件时它是不可见的，但检测侧读得到。
//
// 工具：
//   aigc_label_check  扫目录或单个文件：哪些带标识、哪些没带、字段全不全；report: 'json' / 'md' 出机器可读或 Markdown 报告
//   aigc_label_write  写入标识（docx / xlsx / pptx），写完读回校验
//   aigc_label_audit  只读扫描标识和元数据等交付风险，支持 text / json / md 报告
//
// 核心实现在 lib/（不依赖宿主，命令行 cli.mjs 与测试共用）；这里只做宿主工具注册。
//
// 两个刻意的取舍，都在报告里明说：
//   1. 服务提供者编码不内置。它是接入方在备案链路里拿到的 27 位编码，一个插件内置任何一个人
//      的编码都是错的——写进别人的文件，溯源就指到了不相干的主体。没配置就拒绝写入，不猜。
//   2. ReservedCode1/2 留空且不写进 JSON。规范把它定义为"保护内容、标识完整性的信息"，
//      官方算法要接入单发放的私钥；私钥不能随插件分发，本地链路算不出可验签的值。
//      填一个本地随机值只能让字段看起来非空，反而给检测侧制造"像是有效"的假象。

import Schema from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'
import {
  DEFAULT_EXTENSIONS,
  InputError,
  buildPayload,
  buildReport,
  formatCheckReport,
  formatWriteText,
  relPath,
  resolveInput,
  stampFiles,
  walk,
} from './lib/core.js'
import { auditPath, formatAuditReport } from './lib/audit.js'

export { buildPayload }

export const name = 'aigc-label'
export const inject = ['tools']

export const Config = Schema.object({
  contentProducer: Schema.string()
    .default('')
    .description('生成合成服务提供者编码（27 位，来自接入单）。不配置则拒绝写入。'),
  label: Schema.string().default('1').description('标识取值：1=属于生成合成，2=可能为，3=疑似为。'),
  extensions: Schema.array(Schema.string())
    .default(DEFAULT_EXTENSIONS)
    .description('要处理的 OOXML 扩展名。'),
  auditFailOn: Schema.string().default('error').description('体检判为未通过的最低级别：error、warn、info 或 never。'),
  auditIgnore: Schema.array(Schema.string()).default([]).description('体检默认忽略的规则编号。'),
})

function registerCheck(ctx, config) {
  ctx.tools.register(
    defineTool({
      name: 'aigc_label_check',
      description:
        'Check Office files for the AIGC implicit label required for AI-generated content: reads the ' +
        'docProps/custom.xml AIGC property from each docx/xlsx/pptx and reports whether the label is ' +
        'present and whether its producer fields are complete. Reports what it can and cannot verify ' +
        "instead of assuming the label is valid. Pass report: 'json' for a machine-readable report " +
        "(counts, per-file status and evidence fields), or report: 'md' for a Markdown report that " +
        'can be pasted into a compliance record.',
      parameters: {
        path: {
          type: 'string',
          required: true,
          description: '文件或目录。目录会递归查找 docx/xlsx/pptx。',
        },
        report: {
          type: 'string',
          description:
            '输出格式：text（默认，人读摘要）、json（机器可读报告，含总数、逐文件状态与依据字段）' +
            '或 md（Markdown 报告，可直接贴进合规 / 交付记录）。',
        },
      },
      output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: v }] },
      async execute(args) {
        const input = resolveInput(args.path)
        if (input.error) return input.error

        const format = args.report ? String(args.report).toLowerCase() : 'text'
        if (format !== 'text' && format !== 'json' && format !== 'md') {
          return 'ERROR: report 只能是 text、json 或 md。'
        }

        const exts = config.extensions ?? DEFAULT_EXTENSIONS
        const files = input.isFile ? [input.p] : walk(input.p, exts)
        if (files.length === 0) return `没找到 ${exts.join(' / ')} 文件：${input.p}`

        const report = buildReport({ root: input.p, isFile: input.isFile, files })
        return formatCheckReport(report, format)
      },
    }),
  )
}

function registerWrite(ctx, config) {
  ctx.tools.register(
    defineTool({
      name: 'aigc_label_write',
      description:
        "Write the AIGC implicit label into Office files' docProps/custom.xml, then read it back to " +
        'confirm. Requires the 27-character content-producer code from your filing: it is deliberately ' +
        'not built in, because writing someone else\'s code into a file misattributes its origin. ' +
        'Supports a dry run that reports what would change without touching anything.',
      parameters: {
        path: {
          type: 'string',
          required: true,
          description: '文件或目录。目录会递归处理 docx/xlsx/pptx。',
        },
        producer: {
          type: 'string',
          description: '生成合成服务提供者编码（27 位）。不给就用配置里的 contentProducer。',
        },
        produceId: {
          type: 'string',
          description: '内容制作编号，缺省随机生成 32 位十六进制。',
        },
        label: {
          type: 'string',
          description: '标识取值 1/2/3，缺省用配置。',
        },
        dryRun: {
          type: 'boolean',
          description: '只报告将要写入的内容，不改文件。',
        },
      },
      output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: v }] },
      async execute(args) {
        const input = resolveInput(args.path)
        if (input.error) return input.error

        const producer = String(args.producer ?? config.contentProducer ?? '').trim()
        if (!producer) {
          return [
            'ERROR: 没有服务提供者编码，拒绝写入。',
            '',
            'ContentProducer 是接入方在备案链路里拿到的 27 位编码，不是一个可以随便填的常量。',
            '写错编码等于把这份文件的来源指向了别的主体，比不写标识更糟。',
            '',
            '用法：aigc_label_write({ path, producer: "<你的 27 位编码>" })',
          ].join('\n')
        }
        if (producer.length !== 27) {
          return `ERROR: 编码长度是 ${producer.length}，规范要求 27 位。请核对接入单。`
        }

        const label = String(args.label ?? config.label ?? '1')
        if (!['1', '2', '3'].includes(label)) return 'ERROR: label 只能是 1（属于）、2（可能为）、3（疑似为）。'

        const exts = config.extensions ?? DEFAULT_EXTENSIONS
        const files = input.isFile ? [input.p] : walk(input.p, exts)
        if (files.length === 0) return `没找到 ${exts.join(' / ')} 文件：${input.p}`

        const payload = buildPayload({ producer, produceId: args.produceId ? String(args.produceId) : undefined, label })
        const fileList = files.map((f) => relPath(input.p, f, input.isFile))

        if (args.dryRun) {
          return formatWriteText({ root: input.p, payload, dryRun: true, fileList })
        }

        const { written, failed } = stampFiles({ root: input.p, isFile: input.isFile, files, payload })
        return formatWriteText({ root: input.p, payload, dryRun: false, fileList, written, failed })
      },
    }),
  )
}

function registerAudit(ctx, config) {
  ctx.tools.register(
    defineTool({
      name: 'aigc_label_audit',
      description:
        'Run an offline, read-only audit of Office document packages for AIGC labels, metadata, ' +
        'comments, revisions, hidden content, external links, macros, embedded objects and signatures.',
      parameters: {
        path: { type: 'string', required: true, description: 'OOXML 文件或目录，目录递归扫描。' },
        report: { type: 'string', description: '输出格式：text（默认）、json 或 md。' },
        failOn: { type: 'string', description: '失败阈值：error、warn、info 或 never。' },
        minSeverity: { type: 'string', description: '列出明细的最低级别：info（默认）、warn 或 error。' },
        rules: { type: 'string', description: '只启用指定的规则编号，逗号分隔。' },
        ignore: { type: 'string', description: '忽略指定的规则编号，逗号分隔；提供时覆盖默认忽略清单。' },
      },
      output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: v }] },
      async execute(args) {
        const format = args.report ? String(args.report).toLowerCase() : 'text'
        if (!['text', 'json', 'md'].includes(format)) return 'ERROR: report 只能是 text、json 或 md。'
        try {
          const report = auditPath(args.path, {
            failOn: args.failOn ?? config.auditFailOn,
            minSeverity: args.minSeverity,
            rules: args.rules,
            ignore: args.ignore ?? config.auditIgnore,
          })
          return formatAuditReport(report, format)
        } catch (e) {
          if (e instanceof InputError) return `ERROR: ${e.message}`
          throw e
        }
      },
    }),
  )
}

export function apply(ctx, config) {
  registerCheck(ctx, config)
  registerWrite(ctx, config)
  registerAudit(ctx, config)
}
