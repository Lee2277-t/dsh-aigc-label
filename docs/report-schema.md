# 报告格式（report schema 1.1）

`aigc_label_check` 和 `aigc_label_write` 都能输出机器可读 JSON 报告，供 CI、合规流水线或
自定义看板消费。两个入口共用同一套字段（实现见 [`lib/core.js`](../lib/core.js)）：

| 入口 | 怎么拿 JSON |
| --- | --- |
| 插件工具 | `aigc_label_check({ path: "D:\\deliverables", report: "json" })` |
| 命令行 | `node cli.mjs check D:\deliverables --report json`（打到 stdout） |
| 命令行 | `node cli.mjs check D:\deliverables --report report.json`（写到文件，stdout 仍打印人读摘要） |
| 命令行 | `node cli.mjs write D:\deliverables --producer <27 位编码> --report json` |

`--report json` 时 stdout 只有 JSON，没有别的前缀，可以直接管道给 `jq` 或其它解析器。
`--report <路径>` 时 JSON 写进文件，stdout 保留人读摘要并提示文件位置。

## 顶层字段（`aigc_label_check`）

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `schemaVersion` | string | 报告格式版本，当前 `"1.1"`。字段只增不改；不兼容变更才升主版本。 |
| `tool` | string | `"aigc_label_check"`。 |
| `generatedAt` | string | 生成时间，ISO 8601 UTC。 |
| `root` | string | 被扫描的绝对路径（文件或目录）。 |
| `mode` | string | `"file"` 或 `"directory"`。 |
| `ok` | boolean | `incomplete`、`missing`、`broken` 三项都为 0 时为 `true`。**只有完整标识才算 ok。** |
| `counts` | object | 计数，见下表。 |
| `criteria` | object | 本次判定用的口径，随报告一起下发，避免消费方猜规则。 |
| `files` | array | 逐文件明细，按路径排序（与 `walk` 的字典序一致），见下表。 |

### `counts`

| 字段 | 说明 |
| --- | --- |
| `total` | 参与检查的 OOXML 文件数（按扩展名 `.docx` / `.xlsx` / `.pptx` 收集）。 |
| `complete` | 带完整标识：`Label` + `ContentProducer` + `ProduceID` 三项非空。 |
| `incomplete` | 有 `AIGC` 属性且值是字符串，但 JSON 非法或缺必需字段。 |
| `missing` | 没有 `docProps/custom.xml`，或里面没有 `AIGC` 属性，或属性不是字符串类型。 |
| `broken` | 读不了：不是 ZIP，或 ZIP 缺少 `[Content_Types].xml`（不是 OOXML 包）。 |

### `criteria`

| 字段 | 说明 |
| --- | --- |
| `requiredFields` | `["Label", "ContentProducer", "ProduceID"]`。 |
| `complete` | 完整的中文定义。 |
| `reservedCode.required` | 恒为 `false`：`ReservedCode1/2` 不算缺项（本地算不出可验签值）。 |
| `reservedCode.note` | 为什么不判缺项，以及「检测侧按四项判」的提醒。 |
| `ooxml` | 什么算可读 OOXML。 |

### `files[]`

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `path` | string | 相对 `root` 的路径，统一用 `/` 分隔；单文件输入时是 basename。 |
| `status` | string | `complete` / `incomplete` / `missing` / `broken` 之一。 |
| `label` | string \| null | 从 `docProps/custom.xml` 读到的 `AIGC` 属性原文（紧凑 JSON 字符串）。 |
| `parsed` | object \| null | `label` 解析后的对象；JSON 非法时为 `null`。 |
| `missing` | array | 缺的必需字段名；JSON 非法时为 `["(不是合法 JSON)"]`；`complete` / `broken` 时为空数组。 |
| `reason` | string \| null | 为什么没读到/没读全。`complete` 时为 `null`。 |
| `evidence` | object | 判定依据，见下表。 |

### `files[].evidence`（依据字段）

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `customPart` | string | 固定 `"docProps/custom.xml"`。 |
| `customPartPresent` | boolean | 包里是否有这个 part。 |
| `property` | string | 固定 `"AIGC"`。 |
| `propertyPresent` | boolean | `custom.xml` 里是否找到名为 `AIGC` 的 `property`。 |
| `valueType` | string \| null | 属性值的 XML 类型；正常是 `"lpwstr"`。 |
| `fields` | array \| null | 标识 JSON 的键列表（顺序同写入顺序）；解析失败为 `null`。 |

## `aigc_label_write` 的报告

`node cli.mjs write ... --report json` 输出：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `schemaVersion` / `tool` / `generatedAt` / `root` / `mode` | — | 同上，`tool` 为 `"aigc_label_write"`。 |
| `dryRun` | boolean | 是否只演练。 |
| `ok` | boolean | 全部文件写入且读回一致时为 `true`；`dryRun` 恒为 `true`。 |
| `payload` | string | 实际写入的标识 JSON。 |
| `counts` | object | `total` / `written` / `failed`。 |
| `files` | array | `{ path, status: "planned" \| "written" }`。 |
| `written` | array | `{ path, label }`，写入并读回一致的文件。 |
| `failed` | array | `{ path, reason }`，失败原因（读回不一致、不是 OOXML 等）。 |

## 退出码（命令行）

| 退出码 | `check` | `write` |
| --- | --- | --- |
| `0` | `ok: true`；或加了 `--no-fail` | 全部写入并读回一致 |
| `1` | 存在 `incomplete` / `missing` / `broken` | 有文件写入失败 |
| `2` | 用法错误、路径不存在、没找到可处理的文件、参数非法 | 同左（缺 `--producer`、编码不是 27 位、`--label` 非法等） |

`--no-fail` 只放宽退出码，报告里的 `ok` 仍然如实为 `false`；合规流水线里建议不要用它。

## 完整示例

目录 `D:\deliverables` 下四个文件：`deck.pptx`（完整）、`memo.docx`（缺 `ContentProducer`）、
`notes.xlsx`（无标识）、`zz-broken.docx`（不是 ZIP）。

```json
{
  "schemaVersion": "1.1",
  "tool": "aigc_label_check",
  "generatedAt": "2026-12-07T16:49:23.216Z",
  "root": "D:\\deliverables",
  "mode": "directory",
  "ok": false,
  "counts": {
    "total": 4,
    "complete": 1,
    "incomplete": 1,
    "missing": 1,
    "broken": 1
  },
  "criteria": {
    "requiredFields": ["Label", "ContentProducer", "ProduceID"],
    "complete": "Label、ContentProducer、ProduceID 三项非空",
    "reservedCode": {
      "required": false,
      "note": "ReservedCode1/2 不算缺项：官方算法要接入单发放的私钥，本地链路算不出可验签的值；若检测侧按四项判，本地产物会被判为不完整。"
    },
    "ooxml": "可读 OOXML = ZIP 且含 [Content_Types].xml；否则归为 broken（读不了）。"
  },
  "files": [
    {
      "path": "deck.pptx",
      "status": "complete",
      "label": "{\"Label\":\"1\",\"ContentProducer\":\"123456789012345678901234567\",\"ProduceID\":\"d02db771bd18a32202ae14e0cd5f6103\",\"ContentPropagator\":\"123456789012345678901234567\",\"PropagateID\":\"d02db771bd18a32202ae14e0cd5f6103\"}",
      "parsed": {
        "Label": "1",
        "ContentProducer": "123456789012345678901234567",
        "ProduceID": "d02db771bd18a32202ae14e0cd5f6103",
        "ContentPropagator": "123456789012345678901234567",
        "PropagateID": "d02db771bd18a32202ae14e0cd5f6103"
      },
      "missing": [],
      "reason": null,
      "evidence": {
        "customPart": "docProps/custom.xml",
        "customPartPresent": true,
        "property": "AIGC",
        "propertyPresent": true,
        "valueType": "lpwstr",
        "fields": ["Label", "ContentProducer", "ProduceID", "ContentPropagator", "PropagateID"]
      }
    },
    {
      "path": "memo.docx",
      "status": "incomplete",
      "label": "{\"Label\":\"1\",\"ProduceID\":\"d02db771bd18a32202ae14e0cd5f6103\"}",
      "parsed": {
        "Label": "1",
        "ProduceID": "d02db771bd18a32202ae14e0cd5f6103"
      },
      "missing": ["ContentProducer"],
      "reason": null,
      "evidence": {
        "customPart": "docProps/custom.xml",
        "customPartPresent": true,
        "property": "AIGC",
        "propertyPresent": true,
        "valueType": "lpwstr",
        "fields": ["Label", "ProduceID"]
      }
    },
    {
      "path": "notes.xlsx",
      "status": "missing",
      "label": null,
      "parsed": null,
      "missing": ["Label", "ContentProducer", "ProduceID"],
      "reason": "custom.xml 里没有 AIGC 属性",
      "evidence": {
        "customPart": "docProps/custom.xml",
        "customPartPresent": true,
        "property": "AIGC",
        "propertyPresent": false,
        "valueType": null,
        "fields": null
      }
    },
    {
      "path": "zz-broken.docx",
      "status": "broken",
      "label": null,
      "parsed": null,
      "missing": [],
      "reason": "不是可识别的 ZIP：找不到中央目录",
      "evidence": {
        "customPart": "docProps/custom.xml",
        "customPartPresent": false,
        "property": "AIGC",
        "propertyPresent": false,
        "valueType": null,
        "fields": null
      }
    }
  ]
}
```

## 版本与兼容性

- `schemaVersion` 当前是 `"1.1"`，跟随插件版本走大方向，但字段只增不改：消费方按字段名取值，
  新增字段不应导致解析失败。
- `status` 枚举值是稳定契约（`complete` / `incomplete` / `missing` / `broken`），不要按中文文案解析。
- 判定口径的调整会写进 `criteria` 和 README；1.1 相比 1.0 新增了「ZIP 但缺 `[Content_Types].xml`
  归为 `broken`」，此前这种文件会被误判为 `missing`。
