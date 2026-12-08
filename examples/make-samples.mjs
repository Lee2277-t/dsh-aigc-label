#!/usr/bin/env node
// 生成两个最小 OOXML 示例，用来演示「打标前 / 打标后」的差异：
//
//   examples/samples/no-label.docx      没有 AIGC 标识（before）
//   examples/samples/labeled-deck.pptx  带完整 AIGC 隐式标识（after）
//
// 纯 JS 构造 ZIP，不依赖 Office、网络或第三方库。固定时间戳与固定编码，重复运行
// 输出逐字节一致，所以生成物可以直接提交，CI 也能校验它们没有被改坏。
//
// 跑法：node examples/make-samples.mjs

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildPayload, checkPath, upsertCustomXml, writeZip } from '../lib/core.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const outDir = path.join(here, 'samples')

// 示例编码不是真实接入编码，只用于把字段填满；真实使用时必须换成你接入单里的 27 位编码。
const PRODUCER = '123456789012345678901234567'
const PRODUCE_ID = '0123456789abcdef0123456789abcdef'

const CONTENT_TYPES_HEAD =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>'

const DOCX_CONTENT_TYPES =
  CONTENT_TYPES_HEAD +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
  '</Types>'

const PPTX_CONTENT_TYPES =
  CONTENT_TYPES_HEAD +
  '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>' +
  '<Override PartName="/docProps/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/>' +
  '</Types>'

const DOCX_RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
  '</Relationships>'

const PPTX_RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>' +
  '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties" Target="docProps/custom.xml"/>' +
  '</Relationships>'

const DOCX_DOCUMENT =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n' +
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
  '<w:p><w:r><w:t>样例：这份 docx 没有 AIGC 隐式标识</w:t></w:r></w:p>' +
  '</w:body></w:document>'

const PPTX_PRESENTATION =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n' +
  '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>'

function writePackage(name, entries) {
  const file = path.join(outDir, name)
  fs.writeFileSync(file, writeZip(entries.map(([entryName, text]) => ({ name: entryName, data: Buffer.from(text, 'utf8') }))))
  return file
}

fs.mkdirSync(outDir, { recursive: true })

const docx = writePackage('no-label.docx', [
  ['[Content_Types].xml', DOCX_CONTENT_TYPES],
  ['_rels/.rels', DOCX_RELS],
  ['word/document.xml', DOCX_DOCUMENT],
])

const payload = buildPayload({ producer: PRODUCER, produceId: PRODUCE_ID, label: '1' })
const pptx = writePackage('labeled-deck.pptx', [
  ['[Content_Types].xml', PPTX_CONTENT_TYPES],
  ['_rels/.rels', PPTX_RELS],
  ['ppt/presentation.xml', PPTX_PRESENTATION],
  ['docProps/custom.xml', upsertCustomXml(null, payload)],
])

// 生成完立刻按工具自己的判定口径读一遍：产物坏了就在这里失败，而不是等到 README 里。
const report = checkPath(outDir)
const expected = { total: 2, complete: 1, incomplete: 0, missing: 1, broken: 0 }
for (const [key, value] of Object.entries(expected)) {
  if (report.counts[key] !== value) {
    console.error(`ERROR: 示例不符合预期，${key}=${report.counts[key]}，应为 ${value}`)
    process.exit(1)
  }
}

for (const file of [docx, pptx]) {
  const rel = path.relative(here, file).split(path.sep).join('/')
  console.log(`${rel.padEnd(30)} ${String(fs.statSync(file).size).padStart(5)} B`)
}
console.log(`自检：total=${report.counts.total} complete=${report.counts.complete} missing=${report.counts.missing}`)
