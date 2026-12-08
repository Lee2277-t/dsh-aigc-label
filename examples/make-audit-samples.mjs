#!/usr/bin/env node
// node examples/make-audit-samples.mjs
// 固定标签和 ZIP 时间戳让这四个体检夹具能逐字节重建。

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildPayload, upsertCustomXml, writeZip } from '../lib/core.js'

const outDir = fileURLToPath(new URL('./audit-samples/', import.meta.url))
const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/'
const packageNs = 'http://schemas.openxmlformats.org/package/2006/'
const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const excel = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const ppt = 'http://schemas.openxmlformats.org/presentationml/2006/main'
const types = 'application/vnd.openxmlformats-officedocument.'
const custom = 'docProps/custom.xml'
const core = 'docProps/core.xml'
const coreNs = `xmlns:cp="${packageNs}metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"`
const label = upsertCustomXml(null, buildPayload({
  producer: '123456789012345678901234567',
  produceId: '0123456789abcdef0123456789abcdef',
}))

function rels(entries) {
  return `<Relationships xmlns="${packageNs}relationships">${entries.map(([id, type, target, mode]) =>
    `<Relationship Id="${id}" Type="${type}" Target="${target}"${mode ? ` TargetMode="${mode}"` : ''}/>`,
  ).join('')}</Relationships>`
}

function writeSample(file, main, contentType, parts, extraTypes = {}) {
  const overrides = { [main]: contentType, ...extraTypes }
  const relations = [['rId1', office + 'officeDocument', main]]
  if (parts[custom]) {
    overrides[custom] = types + 'custom-properties+xml'
    relations.push(['rId2', office + 'custom-properties', custom])
  }
  if (parts[core]) {
    overrides[core] = 'application/vnd.openxmlformats-package.core-properties+xml'
    relations.push(['rId3', packageNs + 'metadata/core-properties', core])
  }
  const manifest = `<Types xmlns="${packageNs}content-types">` +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    Object.entries(overrides).map(([name, mime]) => `<Override PartName="/${name}" ContentType="${mime}"/>`).join('') +
    '</Types>'
  const entries = { '[Content_Types].xml': manifest, '_rels/.rels': rels(relations), ...parts }
  const zip = writeZip(Object.entries(entries).map(([name, body]) => ({ name, data: Buffer.from(body, 'utf8') })))
  if (zip.length >= 5_000) throw new Error(`样例超过体积上限：${file}`)
  fs.writeFileSync(path.join(outDir, file), zip)
  console.log(`examples/audit-samples/${file}  ${zip.length} B`)
}

fs.mkdirSync(outDir, { recursive: true })

const document = 'word/document.xml'
const documentType = types + 'wordprocessingml.document.main+xml'
writeSample('leaky.docx', document, documentType, {
  [document]: `<w:document xmlns:w="${word}"><w:body><w:p><w:commentRangeStart w:id="0"/>` +
    '<w:ins w:id="1" w:author="示例作者"><w:r><w:t>待接受修订</w:t></w:r></w:ins>' +
    '<w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p></w:body></w:document>',
  [core]: `<cp:coreProperties ${coreNs}><dc:creator>示例作者</dc:creator>` +
    '<cp:lastModifiedBy>示例审阅人</cp:lastModifiedBy></cp:coreProperties>',
  'word/comments.xml': `<w:comments xmlns:w="${word}"><w:comment w:id="0" w:author="示例审阅人">` +
    '<w:p><w:r><w:t>交付前处理批注</w:t></w:r></w:p></w:comment></w:comments>',
  'word/_rels/document.xml.rels': rels([
    ['rId1', office + 'comments', 'comments.xml'],
    ['rId2', office + 'hyperlink', 'https://example.invalid/private?token=sample', 'External'],
  ]),
}, { 'word/comments.xml': types + 'wordprocessingml.comments+xml' })

writeSample('clean.docx', document, documentType, {
  [document]: `<w:document xmlns:w="${word}"><w:body><w:p/></w:body></w:document>`,
  [core]: `<cp:coreProperties ${coreNs}><dc:creator/><cp:lastModifiedBy/></cp:coreProperties>`,
  [custom]: label,
})

const workbook = 'xl/workbook.xml'
const worksheet = (index) => `xl/worksheets/sheet${index}.xml`
writeSample('hidden-sheet.xlsx', workbook, types + 'spreadsheetml.sheet.main+xml', {
  [workbook]: `<workbook xmlns="${excel}" xmlns:r="${office.replace(/\/$/, '')}"><sheets>` +
    '<sheet name="交付" sheetId="1" r:id="rId1"/><sheet name="内部记录" sheetId="2" r:id="rId2" state="veryHidden"/>' +
    '</sheets></workbook>',
  'xl/_rels/workbook.xml.rels': rels([1, 2].map((i) => [`rId${i}`, office + 'worksheet', `worksheets/sheet${i}.xml`])),
  [worksheet(1)]: `<worksheet xmlns="${excel}"><sheetData/></worksheet>`,
  [worksheet(2)]: `<worksheet xmlns="${excel}"><sheetData/></worksheet>`,
  [custom]: label,
}, { [worksheet(1)]: types + 'spreadsheetml.worksheet+xml', [worksheet(2)]: types + 'spreadsheetml.worksheet+xml' })

const presentation = 'ppt/presentation.xml'
writeSample('macro-deck.pptx', presentation, 'application/vnd.ms-powerpoint.presentation.macroEnabled.main+xml', {
  [presentation]: `<p:presentation xmlns:p="${ppt}"/>`,
  'ppt/_rels/presentation.xml.rels': rels([
    ['rId1', 'http://schemas.microsoft.com/office/2006/relationships/vbaProject', 'vbaProject.bin'],
  ]),
  // 只演示可疑部件，本样例不捆绑真实可执行的宏。
  'ppt/vbaProject.bin': 'Synthetic VBA marker for audit sample',
  [custom]: label,
}, { 'ppt/vbaProject.bin': 'application/vnd.ms-office.vbaProject' })
