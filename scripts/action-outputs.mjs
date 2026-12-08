#!/usr/bin/env node
// GitHub composite Action 的收尾步骤：把 check / audit 的 JSON 报告映射成 action outputs。
//
// 单独成文件，避免在 action.yml 里塞容易出错的多行内联脚本；也不依赖 jq。
// 用法：node scripts/action-outputs.mjs <report.json>
// stdout：true / false（报告的 ok），供 shell 判断是否 exit 1。
// GITHUB_OUTPUT 存在时追加工具对应的计数与 ok。

import fs from 'node:fs'

const file = process.argv[2]
if (!file) {
  process.stderr.write('usage: node scripts/action-outputs.mjs <report.json>\n')
  process.exit(2)
}

let report
try {
  report = JSON.parse(fs.readFileSync(file, 'utf8'))
} catch (e) {
  process.stderr.write(`ERROR: 读不了 JSON 报告 ${file}：${e.message}\n`)
  process.exit(2)
}

if (!report || typeof report !== 'object' || !report.counts || typeof report.ok !== 'boolean') {
  process.stderr.write(`ERROR: 不是 aigc_label_check 报告（缺 counts / ok）：${file}\n`)
  process.exit(2)
}

const isAudit = report.tool === 'aigc_label_audit'
const counts = isAudit
  ? { total: report.counts.files, complete: 0, incomplete: 0, missing: 0, broken: 0 }
  : report.counts
if (isAudit) {
  if (!Array.isArray(report.files) || !['error', 'warn', 'info'].every((key) => Number.isInteger(report.bySeverity?.[key]))) {
    process.stderr.write(`ERROR: 不是有效的 aigc_label_audit 报告（缺 files / bySeverity）：${file}\n`)
    process.exit(2)
  }
  for (const { status } of report.files) {
    if (['complete', 'incomplete', 'missing', 'broken'].includes(status)) counts[status]++
  }
}
const lines = ['total', 'complete', 'incomplete', 'missing', 'broken'].map(
  (key) => `${key}=${Number.isInteger(counts[key]) ? counts[key] : 0}`,
)
lines.push(`ok=${report.ok}`)
if (isAudit) {
  const { error, warn, info } = report.bySeverity
  lines.push(`findings=${error + warn + info}`, `errors=${error}`, `warnings=${warn}`)
}

if (process.env.GITHUB_OUTPUT) {
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`)
}
process.stdout.write(`${report.ok === true}`)
