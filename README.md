# dsh-aigc-label

给 Office 产物写入 / 查验 AIGC 隐式标识。

## 30 秒上手

**1. 装插件**

```
dsh plugin add github:Lee2277-t/dsh-aigc-label
```

**2. 扫一个交付目录**（在 DSH 对话里让模型调用工具）

```
aigc_label_check({ path: "D:\\deliverables" })
```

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

**3. 按需写入**（`producer` 用你在备案链路拿到的 27 位编码，插件不内置任何人的）

```
aigc_label_write({ path: "D:\\deliverables", producer: "<你的 27 位编码>" })
```

写完自动读回校验，不一致就报失败。不想装插件、要在 CI 里跑，用命令行：

```
node cli.mjs check D:\deliverables --report json
node cli.mjs check D:\deliverables --report md    # 可直接贴进合规记录的 Markdown
# 退出码：0 全部完整 · 1 有无标识 / 不完整 / 读不了 · 2 用法或路径错误
```

报告字段、`status` 枚举与退出码规则见 [docs/report-schema.md](docs/report-schema.md)；
版本变更见 [CHANGELOG.md](CHANGELOG.md)。

## 为什么

国内对人工智能生成合成内容有标识要求（GB 45438-2025 /《人工智能生成合成内容标识办法》）。
隐式标识藏在 OOXML 包的 `docProps/custom.xml` 里——一条名为 `AIGC` 的自定义属性，值是紧凑 JSON。

**Office 打开文件时看不见它**，但检测侧读得到。这意味着一件事：你交付了一批文档，
它们到底带没带标识、字段全不全，光看界面是不知道的。

## 两个工具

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

## 机器可读报告与退出码

三个入口共用同一套 JSON（完整字段说明见 [docs/report-schema.md](docs/report-schema.md)）：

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

## 在 CI 里用（GitHub Actions）

仓库自带 composite Action（[action.yml](action.yml)），别的仓库里直接：

```yaml
- uses: actions/checkout@v4
- uses: Lee2277-t/dsh-aigc-label@v1
  with:
    path: deliverables   # 文件或目录；目录递归扫 docx / xlsx / pptx
    report: md           # md（默认）或 json
    # no-fail: true      # 只出报告，不让 job 变红
```

Action 不需要 `npm install`：CLI 只依赖 Node 内置模块，GitHub 托管 runner 自带的 Node 18+
就能跑（要固定版本就在它前面加 `actions/setup-node@v4`）。完整 workflow（含 artifact 归档）
见 [examples/ci-aigc-label.yml](examples/ci-aigc-label.yml)。

产物与判定：

- `report: md`：写到 workspace 根目录 `aigc-label-report.md`，同时贴进 job 的 Step Summary；
- `report: json`：写到 `aigc-label-report.json`；
- 默认只要有一个文件 `incomplete` / `missing` / `broken`，步骤就失败（红）；
  `no-fail: true` 只放宽步骤结果，报告、Step Summary 和 `ok` 输出仍如实为 `false`，
  日志里也会留一条 error 注解提醒未通过；合规门禁建议不要用。

| input | 默认 | 说明 |
| --- | --- | --- |
| `path` | 必填 | 文件或目录；目录递归扫描 `.docx` / `.xlsx` / `.pptx`。 |
| `report` | `md` | `md` 或 `json`，决定报告文件格式。 |
| `no-fail` | `false` | `true` 时检查不通过也不让步骤失败。 |

| output | 说明 |
| --- | --- |
| `total` | 参与检查的 OOXML 文件数。 |
| `complete` | 带完整标识（Label + ContentProducer + ProduceID）。 |
| `incomplete` | 有 AIGC 属性但 JSON 非法或缺字段。 |
| `missing` | 没有可读的 AIGC 属性。 |
| `broken` | 不是可读的 OOXML 包。 |
| `ok` | 上面三类问题都为 0 时才是 `"true"`。 |

`@v1` 跟踪最新 1.x；需要完全可复现就锁到具体版本，如 `Lee2277-t/dsh-aigc-label@v1.2.0`。

## 跑一遍看差异（before / after）

[examples/samples/](examples/samples/) 里有两个纯 JS 生成的最小 OOXML（各不到 2 KB）：
`no-label.docx` 没有 AIGC 标识，`labeled-deck.pptx` 带完整标识。重新生成（字节级可复现）：

```
node examples/make-samples.mjs
```

`labeled-deck.pptx` 里的 `ContentProducer` 是占位值（`123456789012345678901234567`），
**不是真实接入编码**；真正打标时必须换成你接入单里的 27 位编码。

实跑（退出码 1，因为有一份没有标识）：

```
$ node cli.mjs check examples/samples --report md
# AIGC 隐式标识检查报告

- 扫描路径：D:\开发\_gh_audit\repos\dsh-aigc-label\examples\samples
- 扫描时间：2026-12-08T04:31:47.914Z
- 检查模式：目录（递归 .docx / .xlsx / .pptx）
- 结论：**不通过**（1 个文件待处理）

## 汇总

| total | complete | incomplete | missing | broken |
| ---: | ---: | ---: | ---: | ---: |
| 2 | 1 | 0 | 1 | 0 |

## 逐文件明细

| 文件 | 状态 | 缺失字段 | 依据 |
| --- | --- | --- | --- |
| labeled-deck.pptx | complete（完整） | — | AIGC 属性存在（lpwstr）；字段 5 个 |
| no-label.docx | missing（无标识） | Label, ContentProducer, ProduceID | 包内没有 docProps/custom.xml |

## 判定口径

- 完整 = `Label` + `ContentProducer` + `ProduceID` 三项非空。
- `complete`：三项齐全；`incomplete`：有 AIGC 属性但 JSON 非法或缺字段；`missing`：没有 custom.xml、没有 AIGC 属性或值不是字符串；`broken`：不是可读的 OOXML 包。

## 边界声明

- 本报告只检查 OOXML 包内 `docProps/custom.xml` 的 AIGC 隐式标识，不判断服务提供者编码是否属于你这条链路。
- `ReservedCode1/2` 不算缺项：官方算法需要接入单发放的私钥，本地链路算不出可验签的预留码。**本工具不保证检测侧认可这份标识**；若检测侧按四项齐全判定，本地产物可能被判为不完整。
- 不包含显式标识（面向用户的可见提示）；按规范，隐式标识不替代显式标识。

> 由 dsh-aigc-label 生成 · report schema 1.1 · 2026-12-08T04:31:47.914Z
```

对 `missing` 的文件跑 `aigc_label_write` 就会补上标识。想在本地试写，把 `examples/samples`
复制到临时目录再跑，别改动仓库里的示例：

```
node cli.mjs write <临时目录> --producer <你的 27 位编码>
```

## 两个刻意的取舍

### 1. 服务提供者编码不内置

`ContentProducer` 是接入方在备案链路里拿到的 27 位编码。插件里不预置任何人的编码，因为
**写错编码等于把这份文件的来源指向了别的主体，比不写标识更糟**。

没配置就拒绝写入，不猜、不生成一个看起来像的。

### 2. `ReservedCode1/2` 留空且不写进 JSON

规范把它定义为「用于保护内容、标识完整性的信息」，官方算法要接入单发放的私钥 +
密钥版本。私钥不能随插件分发到用户机器，所以本地链路算不出可验签的预留码。

填一个本地随机密钥加密、用完即弃的值，**在构造上就不可能被任何人校验**，只是让字段看起来非空。
留空更诚实，也不给检测侧制造「像是有效预留码」的假象。

代价写在报告里：如果检测侧按「四项齐全」判，本地产物会被判为标识不完整。

## 实现

- 手写 OOXML 包的读写：读中央目录取 part，改写后重新打包。不依赖任何 zip 库。
- 只改三个 part：`docProps/custom.xml`、`[Content_Types].xml`、`_rels/.rels`。其余原样复制，
  重算回填的缓存值、样式、图表都不受影响。
- 写入用临时文件 + 原子替换，中途失败不会留下半个损坏的交付物。
- 已有的其他自定义属性不动，`pid` 自动取下一个可用值。
- 核心逻辑在 [lib/core.js](lib/core.js)，不依赖宿主包：插件入口（[index.js](index.js)）、
  命令行（[cli.mjs](cli.mjs)）和测试共用同一套实现，判定口径不会分叉。

## 验证

自动化行为测试，纯 JS 构造最小 OOXML 包，不需要 Office、网络或宿主依赖：

```
node tests/behavior.test.mjs
# tests 41 · pass 41 · fail 0
```

覆盖：完整 / 缺字段 / 无标识 / 非 OOXML 四种结果，写入后读回校验、重复写入不叠加、
未触碰的 part 与其它自定义属性逐字节保留，文本 / JSON / Markdown 三种报告与退出码，
以及 composite Action 的 JSON → outputs 映射。
CI（[.github/workflows/ci.yml](.github/workflows/ci.yml)）每次 push 都会跑这份测试，
并校验 `action.yml` 是合法 YAML、`examples/samples` 的 Markdown 报告与生成物未被改坏。

另外用 openpyxl / python-docx / python-pptx 生成的真实文件，打标后用同一批库重新打开：

```
✓ report.xlsx: 解析成功 · 10 part · Label=1 · Producer=12345678…
✓ memo.docx:   解析成功 · 18 part · Label=1 · Producer=12345678…
✓ deck.pptx:   解析成功 · 39 part · Label=1 · Producer=12345678…
```

同时校验：CRC 全部正确、`[Content_Types].xml` 已声明、`_rels/.rels` 已引用、
标识能被独立的 XML 解析器读出来。重复写入不会叠加属性。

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
```

## 配置

```yaml
contentProducer: ""     # 27 位编码，不填则拒绝写入
label: "1"              # 1=属于生成合成，2=可能为，3=疑似为
extensions: [.docx, .xlsx, .pptx]
```

## 这个工具不做什么

- **不做显式标识**。按规范，面向用户的界面或内容本身还要有可见提示，隐式标识不替代它。
- 不判断你的编码用得对不对（云端包与本地包各一个，不通用）。
- 不保证真实检测侧认可这份标识——本地算不出可验签的预留码，这一条明写在报告里。

## English

`dsh-aigc-label` writes and verifies the AIGC implicit label that Chinese regulation
(GB 45438-2025) requires in AI-generated Office deliverables. The label lives in
`docProps/custom.xml` as a custom property named `AIGC` whose value is compact JSON.
Office hides it from the UI, but inspection tools can read it — so you cannot tell by
looking at a document whether the label is present or complete.

- `aigc_label_check` scans a file or directory and sorts every docx/xlsx/pptx into
  `complete` / `incomplete` / `missing` / `broken` (not a readable OOXML package).
  Pass `report: "json"` for a machine-readable report with counts, per-file status
  and the evidence fields it was based on, or `report: "md"` for a Markdown report
  that can be pasted into a compliance record.
- `aigc_label_write` writes the label and reads it back to confirm; it never reports
  "should have worked".
- The 27-character content-producer code is deliberately not built in: it comes from
  your own filing, and writing someone else's code would misattribute the file's
  origin. Without it the write is refused.
- `ReservedCode1/2` are deliberately left empty: signing them requires a private key
  issued through the official filing channel, so a local tool cannot produce a
  verifiable value. A random local value would only look valid.

CLI, for CI or compliance pipelines (Node.js ≥ 18):

```
node cli.mjs check ./deliverables --report json   # exit 1 if anything is missing/incomplete
node cli.mjs check ./deliverables --report md     # Markdown for the compliance record
node cli.mjs write ./deliverables --producer <27-char code>
```

In another repository, the composite Action scans a directory and writes
`aigc-label-report.md` (or `.json`), puts the Markdown into the job Step Summary, and
exposes `total` / `complete` / `incomplete` / `missing` / `broken` / `ok` outputs:

```yaml
- uses: Lee2277-t/dsh-aigc-label@v1
  with:
    path: deliverables
    report: md
```

Install as a DSH plugin: `dsh plugin add github:Lee2277-t/dsh-aigc-label`.
Report schema: [docs/report-schema.md](docs/report-schema.md).
Changelog: [CHANGELOG.md](CHANGELOG.md). License: MIT.

## 许可

MIT。
