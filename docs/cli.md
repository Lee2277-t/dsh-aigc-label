# 命令行与插件工具

`dsh-aigc-label` 有两个入口：DSH 插件工具（`aigc_label_check` / `aigc_label_write` / `aigc_label_audit`）和
命令行（`cli.mjs`）。两者共用 [标识检查](../lib/core.js) 与 [体检规则](../lib/audit.js)。

## 安装

```
dsh plugin add github:Lee2277-t/dsh-aigc-label
```

命令行用法（不装插件也能跑，Node.js ≥ 18）：

```
node cli.mjs --help
node cli.mjs check D:\deliverables
node cli.mjs check D:\deliverables --report md
node cli.mjs check D:\deliverables --report report.md --report-json counts.json
node cli.mjs write D:\deliverables --producer <27 位编码> --dry-run
node cli.mjs audit D:\deliverables --strict --report md
```

| 选项 | 适用 | 说明 |
| --- | --- | --- |
| `--report text` | 全部 | 默认的人读摘要（不写报告文件）。 |
| `--report json` | 全部 | 机器可读 JSON 打到 stdout。 |
| `--report md` | 全部 | Markdown 打到 stdout，可直接贴进合规记录。 |
| `--report html` | `audit` | 自包含 HTML 打到 stdout。 |
| `--report <路径>` | 全部 | `.md` 写 Markdown，`audit` 模式下 `.html` 写 HTML，其余后缀写 JSON。stdout 打印人读摘要。 |
| `--report-json <路径>` | 全部 | 额外写一份 JSON，stdout 格式照 `--report`。 |
| `--no-fail` | `check` / `audit` | 报告判定为未通过时仍返回 0，报告照实记录。 |
| `--dry-run` | `write` | 只报告将处理的文件，不改动任何内容。 |
| `--producer <27 位编码>` | `write` | 必填；服务提供者编码，不填拒绝写入。 |
| `--produce-id <id>` | `write` | 可选；指定 `ProduceID`，缺省随机 32 位。 |
| `--label 1\|2\|3` | `write` | 可选；标识类型，默认 `1`。 |
| `--fail-on error\|warn\|info\|never` | `audit` | 未通过的最低级别，默认 `error`。`never` 始终通过。 |
| `--strict` | `audit` | 将失败阈值设为 `warn`。同时传入 `--fail-on` 时以 `--strict` 为准。 |
| `--min-severity info\|warn\|error` | `audit` | 逐文件列出明细的最低级别，默认 `info`。汇总和门槛仍使用全量命中。 |
| `--rules <规则编号列表>` | `audit` | 只启用指定规则。编号用逗号分隔，默认为全部。 |
| `--ignore <规则编号列表>` | `audit` | 忽略指定规则。编号用逗号分隔，优先于 `--rules`。 |

`cli.mjs` 只依赖 Node 内置模块，不需要 `npm install`；完整参数以 `node cli.mjs --help` 为准。
`write` 加 `--dry-run` 只报告将处理的文件，不改动任何内容。

## 三个工具

### `aigc_label_check`

```
aigc_label_check D:\deliverables
4 个 OOXML 文件 · 带完整标识 4 · 不完整 0 · 无标识 0

## 明细
  ✓ deck.pptx — 123456789012345678901234567 · d02db771bd18a32202ae14e0cd5f6103
  ✓ memo.docx — 123456789012345678901234567 · d02db771bd18a32202ae14e0cd5f6103
```

三种结果分开报：带完整标识、有标识但缺字段、无标识。不是可读 OOXML 的文件单独标出来。

传 `report: "json"` 得到机器可读报告（计数、逐文件状态、依据字段）：

```
aigc_label_check({ path: "D:\\deliverables", report: "json" })
```

### `aigc_label_write`

```
aigc_label_write({ path, producer: "<你的 27 位编码>" })
```

写完自动读回校验，不一致就报失败——不写「应该成功了」。

### `aigc_label_audit`

```js
aigc_label_audit({ path: "D:\\deliverables", report: "md", failOn: "warn", minSeverity: "info" })
```

接受 `path`、`report`、`failOn`、`minSeverity`、`rules`、`ignore`。`rules` 和 `ignore` 是逗号分隔的规则编号。每次调用可用 `failOn` 和 `ignore` 覆盖宿主默认值。

## 示例输出

`aigc_label_check D:\deliverables` 的完整输出（4 个文件：1 个完整、1 个不完整、
1 个无标识、1 个读不了）：

```
aigc_label_check D:\deliverables
4 个 OOXML 文件 · 带完整标识 1 · 不完整 1 · 无标识 1 · 读不了 1

## 明细
  ✓ deck.pptx — 123456789012345678901234567 · d02db771bd18a32202ae14e0cd5f6103
  ~ memo.docx — 有标识但缺字段：ContentProducer
  ✗ zz-broken.docx — 不是可读的 OOXML 包（不是可识别的 ZIP：找不到中央目录）

## 没有标识的 1 个
  未逐条列出；需要清单就去掉已打标的文件再查一次，或直接看目录。

## 判定口径
  完整 = Label + ContentProducer + ProduceID 三项非空。
  ReservedCode1/2 不算缺项：官方算法要接入单发放的私钥，本地链路算不出可验签的值，
  留空比填一个本地随机值更诚实。若检测侧按四项判，本地产物会被判为不完整。
```

## 配置

```yaml
contentProducer: ""     # 27 位编码，不填则拒绝写入
label: "1"              # 1=属于生成合成，2=可能为，3=疑似为
extensions: [.docx, .xlsx, .pptx]
auditFailOn: error
auditIgnore: []           # 例：[SIG-001]
```

## 报告与退出码

`--report md|json`、`--report <路径>`、`--report-json <路径>`、`--no-fail` 与退出码规则见
[report.md](report.md)；JSON 字段逐项说明见 [report-schema.md](report-schema.md)。

`audit` 的退出码为 **0** 达到通过条件或启用 `--no-fail`、**1** 有 finding 达到失败阈值、**2** 用法或输入错误。规则、过滤顺序和报告示例见 [audit.md](audit.md)。
