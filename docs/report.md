# 报告与退出码

`aigc_label_check` 和 `aigc_label_write` 都能输出机器可读 JSON 报告，供 CI、合规流水线或
自定义看板消费；`check` 与 `write` 也能输出给人读的 Markdown 报告。字段逐项说明见
[report-schema.md](report-schema.md)；本页讲三个入口的用法、完整样例与退出码规则。

## 机器可读报告与退出码

三个入口共用同一套 JSON（完整字段说明见 [report-schema.md](report-schema.md)）：

```
# 插件工具
aigc_label_check({ path: "D:\\deliverables", report: "json" })

# 命令行：打到 stdout，stdout 只有 JSON，可直接管道
node cli.mjs check D:\deliverables --report json

# 命令行：写到文件，stdout 仍打印人读摘要
node cli.mjs check D:\deliverables --report report.json

# 写入也可以出 JSON
node cli.mjs write D:\deliverables --producer 123456789012345678901234567 --report json
```

`ok` 只有在「没有无标识、没有不完整、没有读不了」时才为 `true`。命令行退出码：

| 退出码 | `check` | `write` |
| --- | --- | --- |
| `0` | 全部带完整标识（或用了 `--no-fail`） | 全部写入并读回一致 |
| `1` | 存在无标识 / 不完整 / 读不了 | 有文件写入失败 |
| `2` | 用法错误、路径不存在、没找到文件 | 缺 `--producer`、编码不是 27 位等 |

`--no-fail` 只放宽退出码，报告里的 `ok` 仍如实为 `false`；合规流水线里建议不要用。

<details>
<summary>完整 JSON 报告示例（点开）</summary>

```json
{
  "schemaVersion": "1.1",
  "tool": "aigc_label_check",
  "generatedAt": "2026-12-07T16:49:57.832Z",
  "root": "D:\\deliverables",
  "mode": "directory",
  "ok": false,
  "counts": {
    "total": 2,
    "complete": 1,
    "incomplete": 1,
    "missing": 0,
    "broken": 0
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
    }
  ]
}
```

</details>

## Markdown 报告

`--report md` 生成可直接贴进合规 / 交付记录的 Markdown：标题、扫描时间、汇总表、逐文件明细
（文件 / 状态 / 缺失字段 / 依据），末尾是判定口径与边界声明。插件侧同样支持：

```
aigc_label_check({ path: "D:\\deliverables", report: "md" })
node cli.mjs check D:\deliverables --report md
node cli.mjs check D:\deliverables --report report.md      # .md 后缀 → Markdown 文件
```

需要人读报告 + CI 解析计数时，加 `--report-json` 只扫一遍：

```
node cli.mjs check D:\deliverables --report compliance.md --report-json report.json
```

`--report <路径>` 按扩展名判断格式：`.md` 写 Markdown，其它写 JSON（原有 `.json` 行为不变）。
`write` 也支持 `--report md`，输出写入结果与失败原因。
