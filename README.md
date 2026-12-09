# dsh-aigc-label

给 Office 产物写入 / 查验 AIGC 隐式标识，并在交付前离线体检。

## 这是什么

国内对人工智能生成合成内容有标识要求（GB 45438-2025 /《人工智能生成合成内容标识办法》）。
隐式标识藏在 OOXML 包的 `docProps/custom.xml` 里——一条名为 `AIGC` 的自定义属性，值是紧凑 JSON。

**Office 打开文件时看不见它**，但检测侧读得到。这意味着一件事：你交付了一批文档，
它们到底带没带标识、字段全不全，光看界面是不知道的。

插件提供三个工具：

- `aigc_label_check`：扫文件或目录，把每个 docx/xlsx/pptx 归入 `complete` / `incomplete` / `missing` / `broken`；
- `aigc_label_write`：写入标识并读回校验，不一致就报失败。
- `aigc_label_audit`：只读扫描标识、作者、批注、修订、隐藏项、外链、宏、嵌入对象和签名。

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

完整示例输出（含「没有标识」与判定口径）见 [docs/cli.md](docs/cli.md)。

报告字段、`status` 枚举与退出码规则见 [docs/report-schema.md](docs/report-schema.md)；
版本变更见 [CHANGELOG.md](CHANGELOG.md)。

**交付前体检**用 Node.js 运行 17 条离线规则，可生成 Markdown、JSON 或 HTML 报告。

```sh
node cli.mjs audit examples/audit-samples --report md
node cli.mjs audit ./deliverables --report html > audit.html
node cli.mjs audit ./deliverables --report "审计报告.html"
```

HTML 可离线打开，支持展开文件及按规则、级别、目录和关键词筛选。传入 `.html` 路径时，stdout 继续打印文本摘要。
默认遇到任何 `error` 就退出 1，包括标识缺失、不完整、读包失败以及无宏扩展名与宏内容不符。加 `--strict` 可让警告也触发失败。

| 规则 | 条数 | 覆盖 |
| --- | ---: | --- |
| `AIGC-001/002` | 2 | 标识缺失或不完整、读包失败 |
| `META-001–004` | 4 | 作者、公司或经理、自定义属性、缩略图 |
| `REV-001` / `CMT-001` | 2 | 修订和批注 |
| `HID-001–003` | 3 | 隐藏工作表、幻灯片、工作表行列 |
| `LNK-001/002` | 2 | 外链与本机路径外链 |
| `MACRO-001/002` | 2 | 宏信号与无宏扩展名不符 |
| `EMB-001` / `SIG-001` | 2 | 嵌入对象和数字签名 |

真实 OOXML 夹具的 6 件主批次中，5 件可读文档的 23 条既有 finding 与损坏件的 1 条读包 finding 均保持一致。
其中 1 份工作簿额外命中预期的 `LNK-002`，`HID-003` 和 `MACRO-002` 均无命中。另用 24 件合成样本生成 HTML，复核了 38 条 finding、目录汇总和浏览器离线筛选。规则、修法与示例见 [docs/audit.md](docs/audit.md)。

## 在 CI 里用（GitHub Actions）

仓库自带 composite Action（[action.yml](action.yml)），别的仓库里直接：

```yaml
- uses: actions/checkout@v4
- uses: Lee2277-t/dsh-aigc-label@v1
  with:
    path: deliverables   # 文件或目录；目录递归扫 docx / xlsx / pptx
    report: md           # md（默认）或 json
    # mode: audit        # 启用交付前体检，默认是 check
    # fail-on: warn      # audit 模式下，警告也会使步骤失败
    # no-fail: true      # 只出报告，不让 job 变红
```

Action 不需要 `npm install`：CLI 只依赖 Node 内置模块，GitHub 托管 runner 自带的 Node 18+
就能跑。`report: md` 写到工作区根目录 `aigc-label-report.md` 并贴进 job 的 Step Summary；
`report: json` 写 `aigc-label-report.json`。`mode: audit` 的两种格式都将 Markdown 贴入 Step Summary。
默认只要有一个文件 `incomplete` / `missing` /
`broken`，步骤就失败；`no-fail: true` 只放宽步骤结果，报告、Step Summary 和 `ok` 输出仍如实为
`false`。完整 workflow（含 artifact 归档）见 [examples/ci-aigc-label.yml](examples/ci-aigc-label.yml)，
inputs / outputs 全表见 [docs/action.md](docs/action.md)。

## 报告格式

判定顺序（一图）：

```text
可读 OOXML？（ZIP 且含 [Content_Types].xml）
├─ 否  → broken（读不了）
└─ 是
   ├─ 无 custom.xml / 无 AIGC 属性 / 值不是字符串 → missing（无标识）
   ├─ 有 AIGC 属性，但 JSON 非法或缺字段        → incomplete（不完整）
   └─ Label + ContentProducer + ProduceID 齐全   → complete（完整）
```

退出码（一表）：

| 退出码 | `check` | `write` |
| --- | --- | --- |
| `0` | 全部带完整标识（或用了 `--no-fail`） | 全部写入并读回一致 |
| `1` | 存在无标识 / 不完整 / 读不了 | 有文件写入失败 |
| `2` | 用法错误、路径不存在、没找到文件 | 缺 `--producer`、编码不是 27 位等 |

`--report md` 生成可直接贴进合规 / 交付记录的 Markdown；`--report json` 输出机器可读 JSON，
`ok` 只有在「没有无标识、没有不完整、没有读不了」时才为 `true`。字段逐项说明见
[docs/report-schema.md](docs/report-schema.md)，完整 JSON / Markdown 示例、`--report-json`
与 `--no-fail` 行为见 [docs/report.md](docs/report.md)。

## 文档索引

| 文档 | 内容 |
| --- | --- |
| [docs/cli.md](docs/cli.md) | 安装、插件工具、CLI 参数、`--dry-run`、配置项 |
| [docs/audit.md](docs/audit.md) | 离线体检、规则和修法、CLI 与报告示例 |
| [docs/report.md](docs/report.md) | JSON / Markdown 报告、退出码、`--report-json`、`--no-fail` |
| [docs/report-schema.md](docs/report-schema.md) | 报告字段逐项说明（schema 1.1 / audit-2） |
| [docs/action.md](docs/action.md) | GitHub Action 的 inputs / outputs / artifact |
| [docs/limits.md](docs/limits.md) | 边界声明、两个刻意的取舍、这个工具不做什么 |
| [docs/faq.md](docs/faq.md) | 常见问题与对应文档入口 |
| [docs/implementation.md](docs/implementation.md) | 实现细节、测试与验证方式 |
| [docs/examples.md](docs/examples.md) | before / after 示例与重跑方法 |
| [docs/english.md](docs/english.md) | English overview |
| [CHANGELOG.md](CHANGELOG.md) | 版本变更 |

## 许可

MIT。
