// 行为测试：用纯 JS 构造最小 OOXML zip，不依赖 Office、网络或宿主依赖。
//
// 跑法：node tests/behavior.test.mjs
// 覆盖：
//   · aigc_label_check 的四种结果：完整 / 有标识缺字段 / 无标识 / 非 OOXML
//   · 写入后读回校验、重复写入不叠加、其它 part 与自定义属性不被破坏
//   · CLI 的 --report json / --report md / --report <路径> / --report-json / --no-fail 与退出码
//   · 人读摘要、JSON 报告与 Markdown 报告的稳定性（防回归）
//   · composite Action 的 JSON → outputs 映射脚本

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { after, describe, test } from 'node:test'

import {
  CUSTOM_PART,
  PROPERTY_NAME,
  REPORT_SCHEMA_VERSION,
  REQUIRED_FIELDS,
  buildPayload,
  checkPath,
  crc32,
  formatCheckReport,
  formatMarkdownReport,
  formatTextReport,
  loadPackage,
  readEntryData,
  readLabel,
  readZipBuffer,
  stampPackage,
  stampFiles,
  writeZip,
} from '../lib/core.js'
import { auditPath, formatAuditReport } from '../lib/audit.js'

const CLI = fileURLToPath(new URL('../cli.mjs', import.meta.url))
const ACTION_OUTPUTS = fileURLToPath(new URL('../scripts/action-outputs.mjs', import.meta.url))
const PRODUCER = '123456789012345678901234567' // 27 位
const PRODUCE_ID = 'a'.repeat(32)
const FMTID = '{D5CDD505-2E9C-101B-9397-08002B2CF9AE}'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-aigc-label-test-'))
after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }))

let caseSeq = 0
function caseDir(name) {
  const dir = path.join(tmpRoot, `${String(++caseSeq).padStart(2, '0')}-${name}`)
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

// ---------------------------------------------------------------- 最小 OOXML 构造

const CONTENT_TYPES_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
  '</Types>'

const RELS_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
  '</Relationships>'

const DOCUMENT_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n' +
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>'

const CUSTOM_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/custom-properties'
const VT_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes'

function customXml(properties) {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n' +
    `<Properties xmlns="${CUSTOM_NS}" xmlns:vt="${VT_NS}">${properties.join('')}</Properties>`
  )
}

function aigcProp(value, pid = 2) {
  return `<property fmtid="${FMTID}" pid="${pid}" name="${PROPERTY_NAME}"><vt:lpwstr>${value}</vt:lpwstr></property>`
}

function textProp(name, value, pid) {
  return `<property fmtid="${FMTID}" pid="${pid}" name="${name}"><vt:lpwstr>${value}</vt:lpwstr></property>`
}

function intProp(name, value, pid) {
  return `<property fmtid="${FMTID}" pid="${pid}" name="${name}"><vt:i4>${value}</vt:i4></property>`
}

function buildPackage({ customProperties, includeCustomPart = true, includeContentTypes = true, parts = {} } = {}) {
  const entries = {}
  if (includeContentTypes) entries['[Content_Types].xml'] = CONTENT_TYPES_XML
  entries['_rels/.rels'] = RELS_XML
  if (includeCustomPart) entries[CUSTOM_PART] = customProperties ?? customXml([])
  entries['word/document.xml'] = DOCUMENT_XML
  return writeZip(Object.entries({ ...entries, ...parts }).map(([name, data]) => ({ name, data: Buffer.from(data) })))
}

function writeFixture(dir, name, options) {
  const file = path.join(dir, name)
  fs.writeFileSync(file, buildPackage(options))
  return file
}

function completePayload() {
  return buildPayload({ producer: PRODUCER, produceId: PRODUCE_ID, label: '1' })
}

// 一个目录里凑齐四种结果，供计数与 CLI 测试复用。
function writeMixedDir(dir) {
  writeFixture(dir, 'complete.docx', { customProperties: customXml([aigcProp(completePayload())]) })
  writeFixture(dir, 'incomplete.xlsx', {
    customProperties: customXml([aigcProp(JSON.stringify({ Label: '1', ProduceID: PRODUCE_ID }))]),
  })
  writeFixture(dir, 'missing.pptx', { customProperties: customXml([]) })
  fs.writeFileSync(path.join(dir, 'broken.docx'), 'this is not a zip')
  return dir
}

function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' })
}

// ---------------------------------------------------------------- ZIP / 构造器自检

describe('测试脚手架：最小 OOXML 包是有效 ZIP', () => {
  test('中央目录、文件名与 CRC 都正确', () => {
    const buf = buildPackage({ customProperties: customXml([aigcProp(completePayload())]) })
    const { entries } = readZipBuffer(buf)
    assert.deepEqual(
      entries.map((e) => e.name),
      ['[Content_Types].xml', '_rels/.rels', CUSTOM_PART, 'word/document.xml'],
    )
    for (const entry of entries) {
      assert.equal(crc32(readEntryData(buf, entry)), entry.crc, `CRC 不匹配：${entry.name}`)
    }
  })
})

// ---------------------------------------------------------------- 四种结果

describe('aigc_label_check：四种结果', () => {
  test('完整标识 → complete，并给出依据字段', () => {
    const dir = caseDir('complete')
    writeFixture(dir, 'deck.pptx', { customProperties: customXml([aigcProp(completePayload())]) })

    const report = checkPath(dir)
    assert.equal(report.schemaVersion, REPORT_SCHEMA_VERSION)
    assert.equal(report.tool, 'aigc_label_check')
    assert.equal(report.mode, 'directory')
    assert.deepEqual(report.counts, { total: 1, complete: 1, incomplete: 0, missing: 0, broken: 0 })
    assert.equal(report.ok, true)

    const [file] = report.files
    assert.equal(file.status, 'complete')
    assert.equal(file.path, 'deck.pptx')
    assert.equal(file.parsed.ContentProducer, PRODUCER)
    assert.equal(file.parsed.ProduceID, PRODUCE_ID)
    assert.deepEqual(file.missing, [])
    assert.equal(file.reason, null)
    assert.equal(file.evidence.customPart, CUSTOM_PART)
    assert.equal(file.evidence.customPartPresent, true)
    assert.equal(file.evidence.property, PROPERTY_NAME)
    assert.equal(file.evidence.propertyPresent, true)
    assert.equal(file.evidence.valueType, 'lpwstr')
    assert.deepEqual(file.evidence.fields, ['Label', 'ContentProducer', 'ProduceID', 'ContentPropagator', 'PropagateID'])
  })

  test('有标识但缺字段 → incomplete，列出缺项', () => {
    const dir = caseDir('incomplete')
    writeFixture(dir, 'memo.docx', {
      customProperties: customXml([aigcProp(JSON.stringify({ Label: '1', ProduceID: PRODUCE_ID }))]),
    })

    const report = checkPath(dir)
    assert.deepEqual(report.counts, { total: 1, complete: 0, incomplete: 1, missing: 0, broken: 0 })
    assert.equal(report.ok, false)
    assert.equal(report.files[0].status, 'incomplete')
    assert.deepEqual(report.files[0].missing, ['ContentProducer'])
    assert.equal(report.files[0].evidence.propertyPresent, true)
  })

  test('标识值不是合法 JSON → incomplete，缺项写清原因', () => {
    const dir = caseDir('invalid-json')
    writeFixture(dir, 'memo.docx', { customProperties: customXml([aigcProp('{not json')]) })

    const report = checkPath(dir)
    assert.equal(report.files[0].status, 'incomplete')
    assert.deepEqual(report.files[0].missing, ['(不是合法 JSON)'])
    assert.equal(report.files[0].parsed, null)
  })

  test('custom.xml 里没有 AIGC 属性 → missing', () => {
    const dir = caseDir('missing-property')
    writeFixture(dir, 'notes.docx', { customProperties: customXml([textProp('Department', 'finance', 2)]) })

    const report = checkPath(dir)
    assert.deepEqual(report.counts, { total: 1, complete: 0, incomplete: 0, missing: 1, broken: 0 })
    assert.equal(report.files[0].status, 'missing')
    assert.equal(report.files[0].reason, 'custom.xml 里没有 AIGC 属性')
    assert.equal(report.files[0].evidence.customPartPresent, true)
    assert.equal(report.files[0].evidence.propertyPresent, false)
  })

  test('整个 custom.xml 都不存在 → missing', () => {
    const dir = caseDir('missing-part')
    writeFixture(dir, 'notes.docx', { includeCustomPart: false })

    const report = checkPath(dir)
    assert.equal(report.files[0].status, 'missing')
    assert.equal(report.files[0].reason, 'no custom.xml')
    assert.equal(report.files[0].evidence.customPartPresent, false)
  })

  test('AIGC 属性不是字符串类型 → missing，并说明类型', () => {
    const dir = caseDir('wrong-type')
    writeFixture(dir, 'notes.docx', { customProperties: customXml([intProp(PROPERTY_NAME, 1, 2)]) })

    const report = checkPath(dir)
    assert.equal(report.files[0].status, 'missing')
    assert.equal(report.files[0].reason, 'AIGC 属性不是字符串类型')
    assert.equal(report.files[0].evidence.propertyPresent, true)
    assert.equal(report.files[0].evidence.valueType, 'i4')
  })

  test('非 ZIP 的 .docx → broken', () => {
    const dir = caseDir('broken-not-zip')
    fs.writeFileSync(path.join(dir, 'fake.docx'), 'plain text pretending to be docx')

    const report = checkPath(dir)
    assert.deepEqual(report.counts, { total: 1, complete: 0, incomplete: 0, missing: 0, broken: 1 })
    assert.equal(report.files[0].status, 'broken')
    assert.match(report.files[0].reason, /不是可识别的 ZIP/)
    assert.equal(report.ok, false)
  })

  test('ZIP 但不是 OOXML（缺 [Content_Types].xml）→ broken', () => {
    const dir = caseDir('broken-not-ooxml')
    fs.writeFileSync(path.join(dir, 'archive.docx'), buildPackage({ includeContentTypes: false }))

    const report = checkPath(dir)
    assert.equal(report.files[0].status, 'broken')
    assert.match(report.files[0].reason, /\[Content_Types\]\.xml/)
  })

  test('混合目录：计数正确，人读摘要与 JSON 报告一致', () => {
    const dir = writeMixedDir(caseDir('mixed'))

    const report = checkPath(dir)
    assert.deepEqual(report.counts, { total: 4, complete: 1, incomplete: 1, missing: 1, broken: 1 })
    assert.equal(report.ok, false)
    assert.deepEqual(
      report.files.map((f) => f.status),
      ['broken', 'complete', 'incomplete', 'missing'],
    )

    const text = formatTextReport(report)
    assert.match(text, /^aigc_label_check /m)
    assert.match(text, /4 个 OOXML 文件 · 带完整标识 1 · 不完整 1 · 无标识 1 · 读不了 1/)
    assert.match(text, /## 明细/)
    assert.match(text, /✓ complete\.docx — 123456789012345678901234567 · a{32}/)
    assert.match(text, /~ incomplete\.xlsx — 有标识但缺字段：ContentProducer/)
    assert.match(text, /✗ broken\.docx — 不是可读的 OOXML 包/)
    assert.match(text, /## 没有标识的 1 个/)
    assert.match(text, /## 判定口径/)
    // 无标识文件不逐条列在明细里（保持 1.0 的输出习惯）
    assert.equal(text.includes('missing.pptx'), false)
  })

  test('报告顶层字段稳定（schema 契约）', () => {
    const report = checkPath(writeMixedDir(caseDir('schema')))
    assert.deepEqual(Object.keys(report), [
      'schemaVersion',
      'tool',
      'generatedAt',
      'root',
      'mode',
      'ok',
      'counts',
      'criteria',
      'files',
    ])
    assert.equal(typeof report.generatedAt, 'string')
    assert.deepEqual(report.criteria.requiredFields, REQUIRED_FIELDS)
    assert.equal(report.criteria.reservedCode.required, false)
    for (const file of report.files) {
      assert.deepEqual(Object.keys(file), ['path', 'status', 'label', 'parsed', 'missing', 'reason', 'evidence'])
      assert.deepEqual(Object.keys(file.evidence), [
        'customPart',
        'customPartPresent',
        'property',
        'propertyPresent',
        'valueType',
        'fields',
      ])
    }
  })

  test('单文件输入：mode=file，路径取 basename', () => {
    const dir = caseDir('single-file')
    const file = writeFixture(dir, 'solo.docx', { customProperties: customXml([aigcProp(completePayload())]) })

    const report = checkPath(file)
    assert.equal(report.mode, 'file')
    assert.equal(report.files[0].path, 'solo.docx')
    assert.equal(report.counts.complete, 1)
  })
})

// ---------------------------------------------------------------- 写入

describe('aigc_label_write：写入、读回、不叠加', () => {
  test('写入后读回一致，Content_Types / _rels 补齐，其它 part 原样保留', () => {
    const dir = caseDir('write-readback')
    const file = writeFixture(dir, 'report.xlsx', { includeCustomPart: false })
    const before = loadPackage(file)
    const documentBefore = before.map.get('word/document.xml')
    const payload = completePayload()

    stampPackage(file, payload)

    const afterPkg = loadPackage(file)
    assert.ok(afterPkg.map.has(CUSTOM_PART))
    assert.deepEqual(afterPkg.map.get('word/document.xml'), documentBefore, '未触碰的 part 必须逐字节一致')

    const info = readLabel([...afterPkg.map.keys()], (n) => afterPkg.map.get(n))
    assert.equal(info.label, payload)

    const contentTypes = afterPkg.map.get('[Content_Types].xml').toString('utf8')
    assert.match(contentTypes, /PartName="\/docProps\/custom\.xml"/)
    const rels = afterPkg.map.get('_rels/.rels').toString('utf8')
    assert.match(rels, /Target="docProps\/custom\.xml"/)

    // 再用 check 读一遍：应当判为完整
    const report = checkPath(file)
    assert.equal(report.ok, true)
    assert.equal(report.files[0].status, 'complete')
  })

  test('重复写入不叠加 AIGC 属性，其它自定义属性保留，pid 不重复', () => {
    const dir = caseDir('write-twice')
    const file = writeFixture(dir, 'memo.docx', {
      customProperties: customXml([textProp('Department', 'finance', 2)]),
    })

    const payload1 = buildPayload({ producer: PRODUCER, produceId: PRODUCE_ID, label: '1' })
    stampPackage(file, payload1)
    const payload2 = buildPayload({ producer: PRODUCER, produceId: 'b'.repeat(32), label: '2' })
    stampPackage(file, payload2)

    const pkg = loadPackage(file)
    const xml = pkg.map.get(CUSTOM_PART).toString('utf8')
    const aigcCount = [...xml.matchAll(new RegExp(`name="${PROPERTY_NAME}"`, 'g'))].length
    assert.equal(aigcCount, 1, 'AIGC 属性只能有一条')
    assert.equal([...xml.matchAll(/name="Department"/g)].length, 1, '其它自定义属性不能被删')

    const info = readLabel([...pkg.map.keys()], (n) => pkg.map.get(n))
    assert.equal(info.label, payload2, '第二次写入的值必须覆盖第一次')

    const pids = [...xml.matchAll(/\bpid="(\d+)"/g)].map((m) => Number(m[1]))
    assert.equal(new Set(pids).size, pids.length, 'pid 不能重复')
  })

  test('stampFiles 返回 written/failed，失败文件不影响成功文件', () => {
    const dir = caseDir('stamp-files')
    writeFixture(dir, 'good.docx', { includeCustomPart: false })
    fs.writeFileSync(path.join(dir, 'bad.docx'), 'not a zip')
    const files = [path.join(dir, 'good.docx'), path.join(dir, 'bad.docx')]

    const { written, failed } = stampFiles({ root: dir, isFile: false, files, payload: completePayload() })
    assert.equal(written.length, 1)
    assert.equal(written[0].path, 'good.docx')
    assert.equal(failed.length, 1)
    assert.equal(failed[0].path, 'bad.docx')
    assert.match(failed[0].reason, /不是可识别的 ZIP/)
  })

  test('非 OOXML 文件写入失败时原文件不被改动', () => {
    const dir = caseDir('write-broken')
    const file = path.join(dir, 'fake.docx')
    const original = Buffer.from('not a zip at all')
    fs.writeFileSync(file, original)

    assert.throws(() => stampPackage(file, completePayload()), /不是可识别的 ZIP/)
    assert.deepEqual(fs.readFileSync(file), original)
  })

  test('buildPayload：字段顺序按规范、空值省略、ProduceID 缺省随机 32 位', () => {
    const data = JSON.parse(buildPayload({ producer: PRODUCER, produceId: PRODUCE_ID, label: '2' }))
    assert.deepEqual(Object.keys(data), ['Label', 'ContentProducer', 'ProduceID', 'ContentPropagator', 'PropagateID'])
    assert.equal(data.Label, '2')
    assert.equal(data.ContentProducer, PRODUCER)
    assert.equal(data.ProduceID, PRODUCE_ID)
    assert.equal(data.ContentPropagator, PRODUCER)
    assert.equal(data.PropagateID, PRODUCE_ID)

    const sparse = JSON.parse(buildPayload({ producer: '', produceId: PRODUCE_ID }))
    assert.deepEqual(Object.keys(sparse), ['Label', 'ProduceID', 'PropagateID'])

    const random = JSON.parse(buildPayload({ producer: PRODUCER }))
    assert.match(random.ProduceID, /^[0-9a-f]{32}$/)
    assert.equal(random.ProduceID, random.PropagateID)
  })
})

// ---------------------------------------------------------------- CLI / 退出码

describe('CLI：--report json、退出码与 --no-fail', () => {
  test('check --report json 只输出 JSON，有问题时退出码 1', () => {
    const dir = writeMixedDir(caseDir('cli-mixed'))
    const res = runCli(['check', dir, '--report', 'json'])

    assert.equal(res.status, 1)
    assert.equal(res.stderr.trim(), '')
    assert.equal(res.stdout.trim().startsWith('{'), true, 'stdout 必须是纯 JSON，便于管道解析')
    const report = JSON.parse(res.stdout)
    assert.equal(report.tool, 'aigc_label_check')
    assert.deepEqual(report.counts, { total: 4, complete: 1, incomplete: 1, missing: 1, broken: 1 })
    assert.equal(report.ok, false)
  })

  test('全部完整时退出码 0', () => {
    const dir = caseDir('cli-ok')
    writeFixture(dir, 'done.docx', { customProperties: customXml([aigcProp(completePayload())]) })

    const res = runCli(['check', dir, '--report', 'json'])
    assert.equal(res.status, 0)
    const report = JSON.parse(res.stdout)
    assert.equal(report.ok, true)
    assert.equal(report.counts.complete, 1)
  })

  test('--no-fail 只放宽退出码，报告里 ok 仍为 false', () => {
    const dir = writeMixedDir(caseDir('cli-no-fail'))
    const res = runCli(['check', dir, '--report', 'json', '--no-fail'])

    assert.equal(res.status, 0)
    assert.equal(JSON.parse(res.stdout).ok, false)
  })

  test('--report <路径> 写 JSON 文件，stdout 仍给人读摘要', () => {
    const dir = writeMixedDir(caseDir('cli-report-file'))
    const out = path.join(caseDir('cli-report-out'), 'nested', 'report.json')

    const res = runCli(['check', dir, '--report', out])
    assert.equal(res.status, 1)
    assert.match(res.stdout, /## 判定口径/)
    assert.match(res.stdout, /JSON 报告已写入/)

    const saved = JSON.parse(fs.readFileSync(out, 'utf8'))
    assert.deepEqual(saved.counts, { total: 4, complete: 1, incomplete: 1, missing: 1, broken: 1 })
  })

  test('默认 text 输出保持 1.0 的摘要格式', () => {
    const dir = writeMixedDir(caseDir('cli-text'))
    const res = runCli(['check', dir])
    assert.equal(res.status, 1)
    assert.match(res.stdout, /4 个 OOXML 文件 · 带完整标识 1 · 不完整 1 · 无标识 1 · 读不了 1/)
    assert.match(res.stdout, /## 判定口径/)
  })

  test('路径不存在 → 退出码 2', () => {
    const res = runCli(['check', path.join(tmpRoot, 'no-such-dir')])
    assert.equal(res.status, 2)
    assert.match(res.stderr, /路径不存在/)
  })

  test('没有可处理的文件 → 退出码 2', () => {
    const res = runCli(['check', caseDir('empty-dir')])
    assert.equal(res.status, 2)
    assert.match(res.stderr, /没找到/)
  })

  test('write --report json 写入成功并读回完整，退出码 0', () => {
    const dir = caseDir('cli-write')
    const file = writeFixture(dir, 'doc.docx', { includeCustomPart: false })

    const res = runCli([
      'write',
      file,
      '--producer',
      PRODUCER,
      '--produce-id',
      PRODUCE_ID,
      '--label',
      '1',
      '--report',
      'json',
    ])
    assert.equal(res.status, 0, res.stderr)
    const report = JSON.parse(res.stdout)
    assert.equal(report.tool, 'aigc_label_write')
    assert.equal(report.ok, true)
    assert.deepEqual(report.counts, { total: 1, written: 1, failed: 0 })

    const check = runCli(['check', file, '--report', 'json'])
    assert.equal(check.status, 0)
    const checked = JSON.parse(check.stdout)
    assert.equal(checked.files[0].status, 'complete')
    assert.equal(checked.files[0].parsed.ProduceID, PRODUCE_ID)
  })

  test('write --dry-run 不改动文件', () => {
    const dir = caseDir('cli-dry-run')
    const file = writeFixture(dir, 'doc.docx', { includeCustomPart: false })
    const before = fs.readFileSync(file)

    const res = runCli(['write', file, '--producer', PRODUCER, '--dry-run'])
    assert.equal(res.status, 0, res.stderr)
    assert.match(res.stdout, /dry run/)
    assert.deepEqual(fs.readFileSync(file), before)
  })

  test('write 缺 producer → 退出码 2', () => {
    const dir = caseDir('cli-write-noproducer')
    const file = writeFixture(dir, 'doc.docx', { includeCustomPart: false })
    const res = runCli(['write', file])
    assert.equal(res.status, 2)
    assert.match(res.stderr, /缺少 --producer/)
  })

  test('write 编码长度不对 / label 非法 → 退出码 2', () => {
    const dir = caseDir('cli-write-invalid')
    const file = writeFixture(dir, 'doc.docx', { includeCustomPart: false })

    const short = runCli(['write', file, '--producer', '123'])
    assert.equal(short.status, 2)
    assert.match(short.stderr, /27 位/)

    const badLabel = runCli(['write', file, '--producer', PRODUCER, '--label', '9'])
    assert.equal(badLabel.status, 2)
    assert.match(badLabel.stderr, /label/)
  })

  test('未知子命令 / 未知选项 → 退出码 2', () => {
    assert.equal(runCli(['frobnicate']).status, 2)
    assert.equal(runCli(['check', tmpRoot, '--nope']).status, 2)
  })
})

// ---------------------------------------------------------------- Markdown 报告

describe('Markdown 报告：检查结果', () => {
  test('混合目录：标题、扫描时间、汇总表、逐文件明细与边界声明', () => {
    const report = checkPath(writeMixedDir(caseDir('md-mixed')))
    const md = formatMarkdownReport(report)

    assert.match(md, /^# AIGC 隐式标识检查报告$/m)
    assert.match(md, /- 扫描时间：\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/)
    assert.match(md, /- 结论：\*\*不通过\*\*（3 个文件待处理）/)
    assert.match(md, /^\| total \| complete \| incomplete \| missing \| broken \|$/m)
    assert.match(md, /^\| 4 \| 1 \| 1 \| 1 \| 1 \|$/m)
    assert.match(md, /^\| 文件 \| 状态 \| 缺失字段 \| 依据 \|$/m)
    assert.match(md, /\| incomplete\.xlsx \| incomplete（不完整） \| ContentProducer \|/)
    assert.match(md, /\| missing\.pptx \| missing（无标识） \| Label, ContentProducer, ProduceID \|/)
    assert.match(md, /\| broken\.docx \| broken（读不了） \| — \| 不是可读的 OOXML 包/)
    assert.match(md, /\| complete\.docx \| complete（完整） \| — \| AIGC 属性存在（lpwstr）；字段 5 个 \|/)
    assert.match(md, /ReservedCode1\/2/)
    assert.match(md, /\*\*本工具不保证检测侧认可这份标识\*\*/)
    // 与 text 摘要不同：Markdown 明细会逐条列出 missing 文件，方便合规留档。
    for (const name of ['broken.docx', 'complete.docx', 'incomplete.xlsx', 'missing.pptx']) {
      assert.ok(md.includes(name), `Markdown 明细缺少 ${name}`)
    }
  })

  test('全部完整时结论为通过', () => {
    const dir = caseDir('md-ok')
    writeFixture(dir, 'done.docx', { customProperties: customXml([aigcProp(completePayload())]) })
    const md = formatMarkdownReport(checkPath(dir))
    assert.match(md, /- 结论：\*\*通过\*\*（全部文件带完整标识）/)
    assert.match(md, /^\| 1 \| 1 \| 0 \| 0 \| 0 \|$/m)
  })

  test('单元格里的竖线被转义，表格不会被文件名 / 原因撑破', () => {
    const report = checkPath(writeMixedDir(caseDir('md-escape')))
    const broken = report.files.find((f) => f.status === 'broken')
    const md = formatMarkdownReport({
      ...report,
      files: [{ ...broken, path: 'a|b.docx', reason: 'bad|zip', missing: [] }],
    })
    assert.ok(md.includes('| a\\|b.docx | broken（读不了）'))
    assert.ok(md.includes('bad\\|zip'))
  })

  test('插件侧 formatCheckReport 与 CLI 共用同一套 md / text / json 渲染', () => {
    const report = checkPath(writeMixedDir(caseDir('md-shared')))
    assert.equal(formatCheckReport(report, 'md'), formatMarkdownReport(report))
    assert.equal(formatCheckReport(report, 'text'), formatTextReport(report))
    assert.deepEqual(JSON.parse(formatCheckReport(report, 'json')), report)
    assert.throws(() => formatCheckReport(report, 'html'), /text、json 或 md/)

    // index.js 里确实把 report 参数交给共享渲染器（不 import 宿主依赖也能校验这层接线）。
    const source = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8')
    assert.match(source, /formatCheckReport\(report, format\)/)
  })
})

describe('CLI：--report md', () => {
  test('check --report md 输出 Markdown，退出码 1', () => {
    const dir = writeMixedDir(caseDir('cli-md'))
    const res = runCli(['check', dir, '--report', 'md'])

    assert.equal(res.status, 1)
    assert.equal(res.stderr.trim(), '')
    assert.match(res.stdout, /^# AIGC 隐式标识检查报告/m)
    assert.match(res.stdout, /^\| total \| complete \| incomplete \| missing \| broken \|$/m)
    assert.match(res.stdout, /^\| 4 \| 1 \| 1 \| 1 \| 1 \|$/m)
    assert.match(res.stdout, /ContentProducer/)
    assert.match(res.stdout, /本工具不保证检测侧认可这份标识/)
  })

  test('check --report md --no-fail 退出码 0，报告里仍是不通过', () => {
    const dir = writeMixedDir(caseDir('cli-md-no-fail'))
    const res = runCli(['check', dir, '--report', 'md', '--no-fail'])
    assert.equal(res.status, 0)
    assert.match(res.stdout, /- 结论：\*\*不通过\*\*/)
  })

  test('--report <路径>.md 写 Markdown 文件，stdout 仍打印人读摘要', () => {
    const dir = writeMixedDir(caseDir('cli-md-file'))
    const out = path.join(caseDir('cli-md-out'), 'nested', 'report.md')

    const res = runCli(['check', dir, '--report', out])
    assert.equal(res.status, 1)
    assert.match(res.stdout, /## 判定口径/)
    assert.match(res.stdout, /Markdown 报告已写入/)

    const md = fs.readFileSync(out, 'utf8')
    assert.match(md, /^# AIGC 隐式标识检查报告/m)
    assert.match(md, /^\| 4 \| 1 \| 1 \| 1 \| 1 \|$/m)
  })

  test('--report-json 额外写 JSON，不改变 stdout 的 Markdown', () => {
    const dir = writeMixedDir(caseDir('cli-md-json'))
    const json = path.join(caseDir('cli-md-json-out'), 'report.json')

    const res = runCli(['check', dir, '--report', 'md', '--report-json', json])
    assert.equal(res.status, 1)
    assert.match(res.stdout, /^# AIGC 隐式标识检查报告/)
    assert.equal(res.stdout.trim().startsWith('{'), false)

    const saved = JSON.parse(fs.readFileSync(json, 'utf8'))
    assert.deepEqual(saved.counts, { total: 4, complete: 1, incomplete: 1, missing: 1, broken: 1 })
    assert.equal(saved.tool, 'aigc_label_check')
  })

  test('write --report md 给出可贴进交付记录的写入报告', () => {
    const dir = caseDir('cli-write-md')
    const file = writeFixture(dir, 'doc.docx', { includeCustomPart: false })

    const res = runCli([
      'write',
      file,
      '--producer',
      PRODUCER,
      '--produce-id',
      PRODUCE_ID,
      '--report',
      'md',
    ])
    assert.equal(res.status, 0, res.stderr)
    assert.match(res.stdout, /^# AIGC 隐式标识写入报告/m)
    assert.match(res.stdout, /- 结论：\*\*成功\*\*/)
    assert.match(res.stdout, /^\| 1 \| 1 \| 0 \|$/m)
    assert.match(res.stdout, /written（已写入）/)
    assert.match(res.stdout, /ReservedCode1\/2/)
  })
})

// ---------------------------------------------------------------- GitHub Action 输出映射

describe('composite Action：JSON 报告 → outputs', () => {
  function runOutputs(reportFile, extraEnv = {}) {
    return spawnSync(process.execPath, [ACTION_OUTPUTS, reportFile], {
      encoding: 'utf8',
      env: { ...process.env, ...extraEnv },
    })
  }

  test('混合目录：六个 outputs 与退出码语义一致', () => {
    const dir = caseDir('action-outputs')
    const deliverables = path.join(dir, 'deliverables')
    fs.mkdirSync(deliverables, { recursive: true })
    const reportFile = path.join(dir, 'report.json')
    fs.writeFileSync(reportFile, JSON.stringify(checkPath(writeMixedDir(deliverables))))
    const githubOutput = path.join(dir, 'github-output')
    fs.writeFileSync(githubOutput, '')

    const res = runOutputs(reportFile, { GITHUB_OUTPUT: githubOutput })
    assert.equal(res.status, 0, res.stderr)
    assert.equal(res.stdout, 'false')
    assert.deepEqual(fs.readFileSync(githubOutput, 'utf8').trim().split('\n'), [
      'total=4',
      'complete=1',
      'incomplete=1',
      'missing=1',
      'broken=1',
      'ok=false',
    ])
  })

  test('全部完整时输出 ok=true', () => {
    const dir = caseDir('action-outputs-ok')
    writeFixture(dir, 'done.docx', { customProperties: customXml([aigcProp(completePayload())]) })
    const reportFile = path.join(dir, 'report.json')
    fs.writeFileSync(reportFile, JSON.stringify(checkPath(dir)))
    const githubOutput = path.join(dir, 'github-output')

    const res = runOutputs(reportFile, { GITHUB_OUTPUT: githubOutput })
    assert.equal(res.status, 0, res.stderr)
    assert.equal(res.stdout, 'true')
    assert.match(fs.readFileSync(githubOutput, 'utf8'), /ok=true/)
  })

  test('报告不存在 / 不是 JSON → 退出码 2', () => {
    const dir = caseDir('action-outputs-bad')
    assert.equal(runOutputs(path.join(dir, 'nope.json')).status, 2)
    const bad = path.join(dir, 'bad.json')
    fs.writeFileSync(bad, 'not json')
    const res = runOutputs(bad)
    assert.equal(res.status, 2)
    assert.match(res.stderr, /读不了 JSON 报告/)

    const notReport = path.join(dir, 'not-a-report.json')
    fs.writeFileSync(notReport, '{}')
    const wrong = runOutputs(notReport)
    assert.equal(wrong.status, 2)
    assert.match(wrong.stderr, /不是 aigc_label_check 报告/)
  })
})

// ---------------------------------------------------------------- OOXML 体检

const authorPart = { 'docProps/core.xml': '<cp:coreProperties><dc:creator>张三</dc:creator></cp:coreProperties>' }

function auditedFixture(dir, name, parts = {}) {
  return writeFixture(dir, name, { customProperties: customXml([aigcProp(completePayload())]), parts })
}

describe('audit：合规规则与证据', () => {
  for (const [label, status, missing] of [
    [undefined, 'missing', ['Label', 'ContentProducer', 'ProduceID']],
    ['{"Label":"1"}', 'incomplete', ['ContentProducer', 'ProduceID']],
    ['{bad', 'incomplete', ['(不是合法 JSON)']],
    ['null', 'incomplete', ['Label', 'ContentProducer', 'ProduceID']],
    ['[1]', 'incomplete', ['Label', 'ContentProducer', 'ProduceID']],
  ]) {
    test(`AIGC-001：${label ?? '没有标签'} → ${status}`, () => {
      const dir = caseDir('audit-label')
      const file = writeFixture(dir, 'test.docx', { customProperties: customXml(label ? [aigcProp(label)] : []) })
      const [row] = auditPath(file).files
      assert.deepEqual(row.aigc, {
        status, missing, parsed: label?.startsWith('{"') ? { Label: '1' } : null,
        reason: status === 'missing' ? 'custom.xml 里没有 AIGC 属性' : null,
      })
      assert.deepEqual(row.findings.map(({ id, evidence }) => ({ id, evidence })), [
        { id: 'AIGC-001', evidence: { status, missing, reason: row.aigc.reason } },
      ])
      assert.equal(checkPath(file).files[0].status, status)
    })
  }

  test('AIGC-002：ZIP 缺清单时停止继续扫描，包括 .docm 的宏规则', () => {
    const dir = caseDir('audit-broken')
    const file = writeFixture(dir, 'damaged.docm', { includeContentTypes: false, parts: authorPart })
    const report = auditPath(file)
    const [row] = report.files
    assert.equal(row.status, 'broken')
    assert.deepEqual(row.findings.map(({ id }) => id), ['AIGC-002'])
    assert.match(row.findings[0].evidence.reason, /\[Content_Types\]\.xml/)
    assert.equal(report.counts.error, 1)
  })

  for (const [id, name, parts, evidence] of [
    ['META-001', 'a.docx', {
      'docProps/core.xml': Buffer.from(`\ufeff<cp:coreProperties><dc:creator><![CDATA[张 & 三]]></dc:creator><cp:lastModifiedBy>${'𠮷'.repeat(81)}</cp:lastModifiedBy></cp:coreProperties>`, 'utf16le'),
    }, { fields: { 'dc:creator': '张 & 三', 'cp:lastModifiedBy': '𠮷'.repeat(80) } }],
    ['META-002', 'a.docx', {
      'docProps/app.xml': '<Properties><Company>测试公司</Company><Manager>李四</Manager></Properties>',
    }, { fields: { Company: '测试公司', Manager: '李四' } }],
    ['META-003', 'a.docx', {
      [CUSTOM_PART]: customXml([aigcProp(completePayload()), textProp('Customer', '保密值不可出现', 3), intProp('Code', 42, 4)]),
    }, { properties: [{ name: 'Customer', type: 'lpwstr' }, { name: 'Code', type: 'i4' }] }],
    ['META-004', 'a.docx', { 'docProps/thumbnail.jpeg': 'synthetic thumbnail' }, { parts: ['docProps/thumbnail.jpeg'] }],
    ['REV-001', 'a.docx', {
      'word/document.xml': '<w:document><w:ins w:id="1"/><w:del/><w:moveFrom/><w:rPrChange/><w:pPrChange/><w:tblPrChange/><!-- <w:moveTo/> --></w:document>',
    }, { markers: ['w:del', 'w:ins', 'w:moveFrom', 'w:pPrChange', 'w:rPrChange', 'w:tblPrChange'], parts: [] }],
    ['REV-001', 'a.xlsx', {
      'xl/revisions/revisionLog1.xml': '<revisions/>',
    }, { markers: [], parts: ['xl/revisions/revisionLog1.xml'] }],
    ['CMT-001', 'a.docx', {
      'word/comments.xml': `<w:comments><w:comment w:author="李四"/><w:comment author='张三'/><w:comment w:author="李四"/></w:comments>`,
    }, { parts: ['word/comments.xml'], authors: ['张三', '李四'] }],
    ['CMT-001', 'a.xlsx', {
      'xl/threadedComments/threadedComment1.xml': '<ThreadedComments/>',
      'xl/comments1.xml': '<comments><authors><author>甲</author></authors></comments>',
    }, { parts: ['xl/comments1.xml', 'xl/threadedComments/threadedComment1.xml'], authors: ['甲'] }],
    ['CMT-001', 'a.pptx', {
      'ppt/comments/comment1.xml': '<p:cmLst><p:cm author="吴五"/></p:cmLst>',
    }, { parts: ['ppt/comments/comment1.xml'], authors: ['吴五'] }],
    ['HID-001', 'a.xlsx', {
      'xl/workbook.xml': `<workbook><sheets><sheet name="首页"/><sheet state = 'hidden' name='内部 &amp; 项目'/><sheet name="台账" state="veryHidden"/></sheets></workbook>`,
    }, { sheets: [{ name: '内部 & 项目', state: 'hidden' }, { name: '台账', state: 'veryHidden' }] }],
    ['HID-002', 'a.pptx', {
      'ppt/presentation.xml': '<p:presentation><p:sldIdLst><p:sldId show="0" r:id="rId1"/><p:sldId id="2"/></p:sldIdLst></p:presentation>',
      'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/></Relationships>',
      'ppt/slides/slide1.xml': '<p:sld show="0"/>',
      'ppt/slides/slide2.xml': '<p:sld show="false"/>',
      'ppt/slides/slide3.xml': '<p:sld show="1"/>',
    }, { count: 2 }],
    ['LNK-001', 'a.xlsx', {
      'xl/externalLinks/externalLink1.xml': '<externalLink/>',
      'xl/_rels/workbook.xml.rels': `<Relationships><Relationship Target='https://name:password@example.invalid:9443/private?token=SECRET#section' Type='hyperlink' TargetMode='External'/>` +
        '<Relationship Type="template" TargetMode="External" Target="file:///C:/secret/template"/>' +
        '<Relationship Target="local.xml"/></Relationships>',
    }, { parts: ['xl/externalLinks/externalLink1.xml'], relationships: [
      { part: 'xl/_rels/workbook.xml.rels', type: 'hyperlink', target: 'https://example.invalid' },
      { part: 'xl/_rels/workbook.xml.rels', type: 'template', target: 'file:' },
    ] }],
    ['MACRO-001', 'a.pptx', { 'ppt/vbaProject.bin': Buffer.from([0, 1, 2]) }, { parts: ['ppt/vbaProject.bin'], extension: null }],
    ['MACRO-001', 'a.xlsx', {
      '[Content_Types].xml': '<Types><Override ContentType="application/vnd.ms-excel.sheet.macroEnabled.main+xml"/></Types>',
    }, { parts: ['[Content_Types].xml'], extension: null }],
    ['EMB-001', 'a.docx', {
      'word/embeddings/item.bin': 'object', 'word/oleObject1.bin': 'object',
    }, { parts: ['word/embeddings/item.bin', 'word/oleObject1.bin'] }],
    ['SIG-001', 'a.docx', { '_xmlsignatures/sig1.xml': '<Signature/>' }, { parts: ['_xmlsignatures/sig1.xml'] }],
  ]) {
    test(`${id}：${Object.keys(parts)[0]}`, () => {
      const file = auditedFixture(caseDir('audit-detect'), name, parts)
      const report = auditPath(file)
      const expectedIds = id === 'MACRO-001' ? [id, 'MACRO-002'] : [id]
      assert.deepEqual(report.files[0].findings.map((hit) => hit.id), expectedIds)
      assert.deepEqual(report.files[0].findings[0].evidence, evidence)
      const rendered = formatAuditReport(report, 'json')
      assert.doesNotMatch(rendered, /保密值不可出现|password|\/private|token=SECRET|C:\/secret/)
      if (id === 'META-001') assert.match(report.files[0].findings[0].detail, /dc:creator=张 & 三/)
    })
  }

  test('MACRO-001：目录递归纳入 .docm/.xlsm/.pptm，扩展名单独作为证据', () => {
    const dir = caseDir('audit-macro-ext')
    const nested = path.join(dir, 'nested')
    fs.mkdirSync(nested)
    for (const extension of ['.docm', '.xlsm', '.pptm']) auditedFixture(nested, `enabled${extension.toUpperCase()}`)
    const report = auditPath(dir)
    assert.equal(report.byRule['MACRO-001'], 3)
    assert.deepEqual(report.files.map(({ findings: [hit] }) => hit.evidence.extension), ['.docm', '.pptm', '.xlsm'])
    assert.match(report.files[0].findings[0].detail, /扩展名本身表明可执行内容/)
  })

  test('完整标识、空作者与无泄漏部件的文件零误报，并保持字节一致', () => {
    const file = auditedFixture(caseDir('audit-clean'), 'clean.docx', {
      'docProps/core.xml': '<cp:coreProperties><dc:creator>  </dc:creator><cp:lastModifiedBy/></cp:coreProperties>',
      'docProps/app.xml': '<Properties><Application>Word</Application></Properties>',
    })
    const before = fs.readFileSync(file)
    const report = auditPath(file)
    assert.equal(report.ok, true)
    assert.deepEqual(report.counts, { files: 1, clean: 1, error: 0, warn: 0, info: 0 })
    assert.deepEqual(report.files[0].findings, [])
    assert.deepEqual(fs.readFileSync(file), before)
  })

  test('目录、各种计数和规则目录稳定；每个文件只归入最高级别', () => {
    const dir = caseDir('audit-counts')
    auditedFixture(dir, 'a.docx', { ...authorPart, 'docProps/app.xml': '<Properties><Company>公司</Company></Properties>' })
    auditedFixture(dir, 'b.docx', { ...authorPart, '_xmlsignatures/sig1.xml': '<Signature/>' })
    writeFixture(dir, 'c.docx', { parts: authorPart })
    auditedFixture(dir, 'd.docx')
    auditedFixture(dir, 'e.docx', { 'docProps/thumbnail.png': 'thumbnail' })
    const { generatedAt, ...report } = auditPath(dir)
    const { generatedAt: _next, ...again } = auditPath(dir)
    assert.deepEqual(report, again)
    assert.match(generatedAt, /^\d{4}-\d\d-\d\dT/)
    assert.equal(report.schemaVersion, 'audit-2')
    assert.equal(report.tool, 'aigc_label_audit')
    assert.equal(report.mode, 'directory')
    assert.equal(report.ok, false)
    assert.deepEqual(report.counts, { files: 5, clean: 1, error: 1, warn: 2, info: 1 })
    assert.deepEqual(report.bySeverity, { error: 1, warn: 4, info: 2 })
    assert.deepEqual(report.byRule, { 'META-001': 3, 'META-002': 1, 'SIG-001': 1, 'AIGC-001': 1, 'META-004': 1 })
    assert.deepEqual(Object.fromEntries(report.rules.map(({ id, severity }) => [id, severity])), {
      'AIGC-001': 'error', 'AIGC-002': 'error', 'META-001': 'warn', 'META-002': 'warn', 'META-003': 'info',
      'META-004': 'info', 'REV-001': 'warn', 'CMT-001': 'warn', 'HID-001': 'warn', 'HID-002': 'info',
      'HID-003': 'warn', 'LNK-001': 'warn', 'LNK-002': 'warn', 'MACRO-001': 'warn',
      'MACRO-002': 'error', 'EMB-001': 'warn', 'SIG-001': 'info',
    })
  })
})


// 新规则的夹具使用 OPC 根关系、各部件的内容类型以及应用实际使用的 XML 结构。
const REL_BASE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships'
const OFFICE_MIME = 'application/vnd.openxmlformats-officedocument'
const rels = (children) => `<Relationships xmlns="${REL_NS}">${children}</Relationships>`

function auditOpcFixture(dir, filename, mainPart, mainType, extraTypes, parts) {
  const entries = {
    '[Content_Types].xml': CONTENT_TYPES_XML.replace(/<Override[^>]+>/,
      `<Override PartName="/${mainPart}" ContentType="${mainType}"/>` +
      `<Override PartName="/${CUSTOM_PART}" ContentType="${OFFICE_MIME}.custom-properties+xml"/>${extraTypes}`),
    '_rels/.rels': rels(`<Relationship Id="rId1" Type="${REL_BASE}/officeDocument" Target="${mainPart}"/>` +
      `<Relationship Id="rId2" Type="${REL_BASE}/custom-properties" Target="${CUSTOM_PART}"/>`),
    [CUSTOM_PART]: customXml([aigcProp(completePayload())]),
    ...parts,
  }
  const file = path.join(dir, filename)
  fs.writeFileSync(file, writeZip(Object.entries(entries).map(([name, data]) => ({ name, data: Buffer.from(data) }))))
  return file
}

function linkDocument(dir, target, type = 'hyperlink', mode = 'External') {
  return auditOpcFixture(dir, 'links.docx', 'word/document.xml', `${OFFICE_MIME}.wordprocessingml.document.main+xml`, '', {
    'word/document.xml': DOCUMENT_XML.replace('<w:body/>', `<w:body xmlns:r="${REL_BASE}"><w:p>` +
      '<w:hyperlink r:id="rId1"><w:r><w:t>链接</w:t></w:r></w:hyperlink></w:p></w:body>'),
    'word/_rels/document.xml.rels': rels(`<Relationship Id="rId1" Type="${REL_BASE}/${type}" Target="${target}" TargetMode="${mode}"/>`),
  })
}

function workbookFixture(dir, name, { rows = '', columns = '', target = '/xl/worksheets/sheet7.xml' } = {}) {
  const main = 'xl/workbook.xml'
  const sheet = 'xl/worksheets/sheet7.xml'
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
  const extra = `<Override PartName="/${sheet}" ContentType="${OFFICE_MIME}.spreadsheetml.worksheet+xml"/>`
  return auditOpcFixture(dir, name, main, `${OFFICE_MIME}.spreadsheetml.sheet.main+xml`, extra, {
    [main]: `<workbook xmlns="${ns}" xmlns:r="${REL_BASE}"><sheets>` +
      '<sheet name="预算 &amp; 进度" sheetId="3" r:id="rId9"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': rels(`<Relationship Id="rId9" Type="${REL_BASE}/worksheet" Target="${target}"/>`),
    [sheet]: `<worksheet xmlns="${ns}">${columns ? `<cols>${columns}</cols>` : ''}<sheetData>${rows}</sheetData></worksheet>`,
  })
}

function macroFixture(dir, name, { vba = false, macroType = false } = {}) {
  const override = vba ? '<Override PartName="/word/vbaProject.bin" ContentType="application/vnd.ms-office.vbaProject"/>' : ''
  const parts = { 'word/document.xml': DOCUMENT_XML }
  if (vba) {
    // 宏识别基于包结构。占位部件不含可执行内容。
    parts['word/vbaProject.bin'] = 'test fixture'
    parts['word/_rels/document.xml.rels'] = rels('<Relationship Id="rId1" ' +
      'Type="http://schemas.microsoft.com/office/2006/relationships/vbaProject" Target="vbaProject.bin"/>')
  }
  const contentType = macroType ? 'application/vnd.ms-word.document.macroEnabled.main+xml' : `${OFFICE_MIME}.wordprocessingml.document.main+xml`
  return auditOpcFixture(dir, name, 'word/document.xml', contentType, override, parts)
}

describe('audit-2：新规则与目录汇总', () => {
  for (const [target, marker, type] of [
    ['file:///C:/Users/PrivateName/folder/data.xlsx', 'file:…', 'externalLinkPath'],
    ['file://private-server/share/PrivateName/data.xlsx', 'file:…'],
    [String.raw`c:\Users\PrivateName\folder\data.xlsx`, 'C:…'],
    ['D:/Users/PrivateName/folder/data.xlsx', 'D:…'],
    [String.raw`\\private-server\share\PrivateName\data.xlsx`, 'file:…'],
    ['/Users/PrivateName/folder/data.xlsx', 'file:…'],
    ['/home/PrivateName/folder/data.xlsx', 'file:…'],
  ]) {
    test(`LNK-002 检测并脱敏 ${target.split('PrivateName')[0]}`, () => {
      const file = linkDocument(caseDir('local-link'), target, type)
      const report = auditPath(file)
      const hit = report.files[0].findings.find(({ id }) => id === 'LNK-002')
      assert.equal(hit?.severity, 'warn')
      assert.ok(hit.detail.includes(marker))
      assert.doesNotMatch(formatAuditReport(report, 'json'), /PrivateName|private-server|data\.xlsx/)
    })
  }

  for (const [target, type, mode] of [
    ['https://example.invalid/Users/Tester/file', 'hyperlink', 'External'],
    ['../archive/file.docx', 'hyperlink', 'External'],
    ['/word/document.xml', 'customXml', 'Internal'],
    ['file:///Users/Tester/template.dotx', 'attachedTemplate', 'External'],
  ]) {
    test(`LNK-002 边界：${mode} ${type} ${target}`, () => {
      const file = linkDocument(caseDir('other-link'), target, type, mode)
      assert.equal(auditPath(file).byRule['LNK-002'], undefined)
    })
  }

  test('HID-003 通过关系取得表名并汇总实际行列数', () => {
    const file = workbookFixture(caseDir('hidden-grid'), 'grid.xlsx', {
      rows: '<row r="1" hidden="1"/><row r="2" hidden="true"/><row r="3" hidden="0"/>',
      columns: '<col min="2" max="4" hidden="1"/><col min="5" max="5" hidden="true"/>',
    })
    const [hit] = auditPath(file).files[0].findings
    assert.equal(hit?.id, 'HID-003')
    assert.equal(hit.severity, 'warn')
    assert.deepEqual(hit.evidence.sheets, [{ name: '预算 & 进度', hiddenRows: 2, hiddenColumns: 4 }])
    assert.match(hit.detail, /预算 & 进度.*2 行.*4 列/)
  })

  test('HID-003 单独隐藏列，支持相对工作表部件', () => {
    const file = workbookFixture(caseDir('hidden-column'), 'grid.xlsx', {
      columns: '<col hidden="1" min="2" max="2"/>', target: 'worksheets/sheet7.xml',
    })
    assert.match(auditPath(file).files[0].findings[0].detail, /预算 & 进度.*0 行.*1 列/)
  })

  test('HID-003 跳过可见行列及 XML 注释中的标记', () => {
    const file = workbookFixture(caseDir('visible-grid'), 'grid.xlsx', {
      rows: '<row r="1"/><row r="2" hidden="false"/><!-- <row r="3" hidden="1"/> -->',
      columns: '<col min="2" max="2" hidden="0"/>',
    })
    assert.deepEqual(auditPath(file).files[0].findings, [])
  })

  test('MACRO-002 无宏 Word 含 VBA 部件，默认门槛判失败', () => {
    const file = macroFixture(caseDir('mismatch-vba'), 'ordinary.DOCX', { vba: true })
    const report = auditPath(file)
    const hit = report.files[0].findings.find(({ id }) => id === 'MACRO-002')
    assert.equal(hit?.severity, 'error')
    assert.match(hit.detail, /word\/vbaProject\.bin/)
    assert.equal(report.ok, false)
  })

  test('MACRO-002 仅声明 macroEnabled 也命中', () => {
    const file = macroFixture(caseDir('mismatch-type'), 'ordinary.docx', { macroType: true })
    assert.match(auditPath(file, { rules: 'MACRO-002' }).files[0].findings[0].detail, /\[Content_Types\]\.xml/)
  })

  test('MACRO-002 启用宏的 Word 保留 MACRO-001，且无格式不符命中', () => {
    const file = macroFixture(caseDir('normal-vba'), 'regular.docm', { vba: true, macroType: true })
    assert.deepEqual(auditPath(file).byRule, { 'MACRO-001': 1 })
  })

  test('MACRO-002 普通工作簿无命中', () => {
    const file = workbookFixture(caseDir('normal-xlsx'), 'ordinary.xlsx')
    assert.equal(auditPath(file).byRule['MACRO-002'], undefined)
  })

  test('byDirectory 按第一层目录汇总完整 finding，根文件用点号', () => {
    const dir = caseDir('directory-counts')
    const nested = path.join(dir, '__proto__', 'inner')
    fs.mkdirSync(nested, { recursive: true })
    auditedFixture(dir, 'clean.docx')
    auditedFixture(nested, 'signed.docx', { ...authorPart, '_xmlsignatures/sig.xml': '<Signature/>' })
    writeFixture(nested, 'not-marked.docx', { parts: authorPart })
    const report = auditPath(dir, { minSeverity: 'error' })
    assert.equal(report.root, '.')
    assert.deepEqual(report.byDirectory, {
      '.': { files: 1, clean: 1, error: 0, warn: 0, info: 0 },
      ['__proto__']: { files: 2, clean: 0, error: 1, warn: 2, info: 1 },
    })
    assert.equal(report.files.find(({ path }) => path.endsWith('signed.docx')).findings.length, 0)
  })

  test('byDirectory 单文件归到根目录，忽略新规则后重算计数', () => {
    const file = linkDocument(caseDir('ignore-local'), '/home/Tester/test.docx')
    const report = auditPath(file, { rules: 'LNK-002', ignore: 'LNK-002' })
    assert.deepEqual(report.byDirectory, { '.': { files: 1, clean: 1, error: 0, warn: 0, info: 0 } })
  })
})

describe('audit-2：HTML 内容与 CLI', () => {
  test('HTML 对文件名、目录、标题与明细转义，保留表格和边界', () => {
    const dir = caseDir('html-escape')
    const nested = path.join(dir, "研&发'")
    fs.mkdirSync(nested)
    auditedFixture(nested, "清单&'.docx", { 'docProps/core.xml': '<dc:creator>&lt;script&gt; &amp; &quot; &apos;</dc:creator>' })
    const report = auditPath(dir)
    report.rules.find(({ id }) => id === 'META-001').title = '作者 <标题> & "引号"'
    report.files[0].findings[0].title = '用户 <标题> & "引号"'
    const html = formatAuditReport(report, 'html')
    assert.match(html, /^<!doctype html>/i)
    assert.match(html, /研&amp;发&#39;\/清单&amp;&#39;\.docx/)
    assert.match(html, /作者 &lt;标题&gt; &amp; &quot;引号&quot;/)
    assert.match(html, /用户 &lt;标题&gt; &amp; &quot;引号&quot;/)
    assert.match(html, /dc:creator=&lt;script&gt; &amp; &quot; &#39;/)
    assert.match(html, /文件 1 份，其中 0 份没有 finding/)
    assert.match(html, /<td>warn<\/td><td>1<\/td><td>1<\/td>/)
    assert.match(html, /<td>研&amp;发&#39;<\/td><td>1<\/td><td>0<\/td><td>0<\/td><td>1<\/td><td>0<\/td>/)
    assert.match(html, /边界声明[\s\S]*只读启发式扫描[\s\S]*修法/)
    assert.ok(!html.includes(dir))
    assert.doesNotMatch(html, /<(?:link|iframe|img)\b|<script[^>]*\bsrc\s*=|@import\b|url\s*\(/i)
  })

  test('CLI --report html 仅输出 HTML，未通过时退出 1', () => {
    const file = macroFixture(caseDir('html-stdout'), 'wrong.docx', { macroType: true })
    const res = runCli(['audit', file, '--report', 'html'])
    assert.equal(res.status, 1, res.stderr)
    assert.match(res.stdout, /^<!doctype html>[\s\S]*未通过（fail-on: error）[\s\S]*MACRO-002/)
    assert.match(res.stdout, /<details[\s\S]*wrong\.docx/)
  })

  test('CLI 将 .html 报告与 JSON sidecar 写盘，stdout 保留摘要', () => {
    const dir = caseDir('html-file')
    const file = workbookFixture(dir, 'clean.xlsx')
    const htmlPath = path.join(dir, '报告.html')
    const jsonPath = path.join(dir, '报告.json')
    const res = runCli(['audit', file, '--report', htmlPath, '--report-json', jsonPath])
    assert.equal(res.status, 0, res.stderr)
    assert.match(res.stdout, /^aigc_label_audit \./)
    assert.match(res.stdout, /HTML 报告已写入/)
    assert.match(fs.readFileSync(htmlPath, 'utf8'), /^<!doctype html>[\s\S]*通过（fail-on: error）/)
    assert.equal(JSON.parse(fs.readFileSync(jsonPath)).schemaVersion, 'audit-2')
  })

  test('CLI HTML --no-fail 仍写未通过，无法写入报告时退出 2', () => {
    const dir = caseDir('html-exit')
    const file = writeFixture(dir, 'unlabeled.docx')
    const res = runCli(['audit', file, '--report=html', '--no-fail'])
    assert.equal(res.status, 0, res.stderr)
    assert.match(res.stdout, /未通过（fail-on: error）/)
    const invalid = runCli(['audit', file, '--report', path.join(dir, 'unlabeled.docx', '报告.html')])
    assert.equal(invalid.status, 2, invalid.stderr)
    assert.match(invalid.stderr, /请确认报告路径可写或换一个路径/)
  })
})

describe('CLI：audit 报告与门槛', () => {
  test('默认 text 含摘要、符号明细与修法；JSON 输出支持单件', () => {
    const file = auditedFixture(caseDir('audit-text'), 'authored.docx', authorPart)
    const text = runCli(['audit', file])
    assert.equal(text.status, 0, text.stderr)
    assert.match(text.stdout, /^aigc_label_audit /)
    assert.match(text.stdout, /只有 warn 1 · 只有 info 0 · 读不了 0/)
    assert.match(text.stdout, /! META-001 作者信息：dc:creator=张三/)
    assert.match(text.stdout.trimEnd().split('\n').at(-1), /OOXML 部件.+修法/)
    const json = runCli(['audit', file, '--report=json'])
    assert.equal(json.status, 0, json.stderr)
    assert.equal(JSON.parse(json.stdout).files[0].path, 'authored.docx')
  })

  test('md stdout、md 路径、json 路径与额外 JSON 都可用', () => {
    const dir = caseDir('audit-formats')
    const file = auditedFixture(dir, 'authored.docx', { 'docProps/core.xml': '<dc:creator>&lt;br&gt; | 张三</dc:creator>' })
    const markdown = path.join(dir, 'result.md')
    const sidecar = path.join(dir, 'sidecar.json')
    const json = path.join(dir, 'result.json')
    const stdout = runCli(['audit', file, '--report', 'md', '--report-json', sidecar])
    assert.equal(stdout.status, 0, stdout.stderr)
    assert.match(stdout.stdout, /^# OOXML 文档合规体检报告/m)
    assert.match(stdout.stdout, /^\| warn \| 1 \| 1 \|$/m)
    assert.match(stdout.stdout, /## 规则命中/)
    assert.match(stdout.stdout, /^- \[warn\] META-001 作者信息：dc:creator=&lt;br&gt; \| 张三$/m)
    assert.match(stdout.stdout, /## 边界声明/)
    const fromFile = runCli(['audit', file, '--report', markdown])
    assert.equal(fromFile.status, 0, fromFile.stderr)
    assert.match(fromFile.stdout, /^aigc_label_audit /)
    assert.match(fs.readFileSync(markdown, 'utf8'), /## 逐文件明细/)
    assert.equal(runCli(['audit', file, '--report', json]).status, 0)
    assert.deepEqual(JSON.parse(fs.readFileSync(json)).byRule, JSON.parse(fs.readFileSync(sidecar)).byRule)
  })

  for (const [flags, failOn, status] of [
    [['--fail-on', 'error'], 'error', 0],
    [['--fail-on', 'warn'], 'warn', 1],
    [['--fail-on', 'info'], 'info', 1],
    [['--fail-on', 'never'], 'never', 0],
    [['--fail-on', 'never', '--strict'], 'warn', 1],
    [['--strict'], 'warn', 1],
  ]) {
    test(`${flags.join(' ')} → 退出 ${status}`, () => {
      const file = auditedFixture(caseDir('audit-threshold'), 'warn.docx', authorPart)
      const res = runCli(['audit', file, '--report', 'json', ...flags])
      assert.equal(res.status, status, res.stderr)
      const report = JSON.parse(res.stdout)
      assert.equal(report.failOn, failOn)
      assert.equal(report.ok, status === 0)
    })
  }

  test('--min-severity 只裁剪逐文件明细，级别计数、规则计数和门槛仍用全量', () => {
    const file = auditedFixture(caseDir('audit-min'), 'warn.docx', { ...authorPart, '_xmlsignatures/sig1.xml': '<Signature/>' })
    const res = runCli(['audit', file, '--fail-on', 'warn', '--min-severity', 'error', '--report', 'json'])
    assert.equal(res.status, 1, res.stderr)
    const report = JSON.parse(res.stdout)
    assert.deepEqual(report.files[0].findings, [])
    assert.deepEqual(report.byRule, { 'META-001': 1, 'SIG-001': 1 })
    assert.deepEqual(report.bySeverity, { error: 0, warn: 1, info: 1 })
    assert.equal(report.counts.warn, 1)
    assert.equal(report.counts.clean, 0)
    assert.equal(report.ok, false)
  })

  test('只有 info 时通过 warn 门槛，在 info 门槛失败', () => {
    const file = auditedFixture(caseDir('audit-info'), 'signed.docx', { '_xmlsignatures/sig1.xml': '<Signature/>' })
    const warn = runCli(['audit', file, '--fail-on', 'warn'])
    assert.equal(warn.status, 0, warn.stderr)
    assert.match(warn.stdout, /i SIG-001/)
    const info = runCli(['audit', file, '--fail-on', 'info'])
    assert.equal(info.status, 1, info.stderr)
    assert.match(info.stdout, /结论：未通过/)
  })

  test('--rules 白名单与 --ignore 黑名单，忽略优先且不改变标签状态', () => {
    const file = writeFixture(caseDir('audit-rules'), 'unlabeled.docx', {
      parts: { ...authorPart, 'word/comments.xml': '<w:comments/>' },
    })
    const res = runCli(['audit', file, '--report', 'json', '--rules', 'META-001, CMT-001', '--ignore', 'CMT-001'])
    assert.equal(res.status, 0, res.stderr)
    const report = JSON.parse(res.stdout)
    assert.deepEqual(report.byRule, { 'META-001': 1 })
    assert.equal(report.files[0].status, 'missing')
    assert.equal(report.rules.length, 17)
  })

  for (const flags of [['--rules', 'NO-001'], ['--ignore=NO-001'], ['--unknown=1'], ['--bogus'], ['--fail-on', 'highest'], ['--min-severity', 'never']]) {
    test(`${flags.join(' ')} → 用法错误 2`, () => {
      const file = auditedFixture(caseDir('audit-usage'), 'clean.docx')
      const res = runCli(['audit', file, ...flags, '--no-fail'])
      assert.equal(res.status, 2, res.stderr)
      assert.match(res.stderr, /^ERROR: /)
    })
  }

  test('路径不存在、扩展名不支持或目录为空都退出 2', () => {
    const dir = caseDir('audit-paths')
    const wrong = auditedFixture(dir, 'other.zip')
    for (const target of [dir, wrong, path.join(dir, 'missing.docx')]) {
      assert.equal(runCli(['audit', target]).status, 2)
    }
  })

  test('--no-fail 只影响退出码，JSON 与 text 仍显示未通过', () => {
    const file = writeFixture(caseDir('audit-nofail'), 'unlabeled.docx')
    const json = runCli(['audit', file, '--report', 'json', '--no-fail'])
    assert.equal(json.status, 0, json.stderr)
    assert.equal(JSON.parse(json.stdout).ok, false)
    const text = runCli(['audit', file, '--no-fail'])
    assert.equal(text.status, 0, text.stderr)
    assert.match(text.stdout, /结论：未通过/)
  })

  test('报告不能写入源文件，也不能通过同 inode 的路径覆盖源文件', () => {
    const dir = caseDir('audit-readonly')
    const file = auditedFixture(dir, 'clean.docx')
    const link = path.join(dir, 'alias.json')
    const sidecar = path.join(dir, 'other.json')
    fs.linkSync(file, link)
    const before = fs.readFileSync(file)
    for (const target of [file, link]) {
      const res = runCli(['audit', dir, '--report', target, '--report-json', sidecar])
      assert.equal(res.status, 2, res.stderr)
      assert.match(res.stderr, /报告路径指向待扫描文件/)
      assert.deepEqual(fs.readFileSync(file), before)
      assert.equal(fs.existsSync(sidecar), false)
    }
    assert.equal(runCli(['audit', file, '--report-json', link]).status, 2)
  })

  test('Action outputs 复用 AIGC 状态归类，ok 取全量阈值结果', () => {
    const dir = caseDir('audit-action')
    const file = writeFixture(dir, 'warn.docx', { parts: { ...authorPart, '_xmlsignatures/sig1.xml': '<Signature/>' } })
    const githubOutput = path.join(dir, 'github-output')
    const reportFile = path.join(dir, 'report.json')
    const audit = runCli(['audit', file, '--report-json', reportFile, '--min-severity', 'error', '--no-fail'])
    assert.equal(audit.status, 0, audit.stderr)
    const res = spawnSync(process.execPath, [ACTION_OUTPUTS, reportFile], {
      encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: githubOutput },
    })
    assert.equal(res.status, 0, res.stderr)
    assert.equal(res.stdout, 'false')
    assert.deepEqual(fs.readFileSync(githubOutput, 'utf8').trim().split('\n'), [
      'total=1', 'complete=0', 'incomplete=0', 'missing=1', 'broken=0', 'ok=false',
    ])
  })
})
