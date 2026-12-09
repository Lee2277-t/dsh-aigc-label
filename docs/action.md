# 在 CI 里用（GitHub Actions）

仓库自带 composite Action（[action.yml](../action.yml)），别的仓库里直接：

```yaml
- uses: actions/checkout@v4
- uses: Lee2277-t/dsh-aigc-label@v1
  with:
    path: deliverables   # 文件或目录；目录递归扫 docx / xlsx / pptx
    report: md           # md（默认）或 json
    # mode: audit        # 交付前体检
    # strict: true       # 体检遇到 warn 或 error 即失败
    # no-fail: true      # 只出报告，不让 job 变红
```

Action 不需要 `npm install`：CLI 只依赖 Node 内置模块，GitHub 托管 runner 自带的 Node 18+
就能跑（要固定版本就在它前面加 `actions/setup-node@v4`）。完整 workflow（含 artifact 归档）
见 [examples/ci-aigc-label.yml](../examples/ci-aigc-label.yml)。

产物与判定：

- `report: md`：写到 workspace 根目录 `aigc-label-report.md`，同时贴进 job 的 Step Summary；
- `report: json`：写到 `aigc-label-report.json`。`mode: audit` 同时把 Markdown 贴进 Step Summary；
- 默认只要有一个文件 `incomplete` / `missing` / `broken`，步骤就失败（红）；
  `no-fail: true` 只放宽步骤结果，报告、Step Summary 和 `ok` 输出仍如实为 `false`，
  日志里也会留一条 error 注解提醒未通过；合规门禁建议不要用。
- `mode: audit` 用 `fail-on` 判定是否通过。`strict: true` 将阈值设为 `warn`。`no-fail: true` 照常产生报告与 outputs，未通过时留 warning 注解并让步骤成功。

| input | 默认 | 说明 |
| --- | --- | --- |
| `path` | 必填 | 文件或目录，递归扫描 `.docx` / `.xlsx` / `.pptx`。`audit` 也扫描 `.docm` / `.xlsm` / `.pptm`。 |
| `mode` | `check` | `check` 查隐式标识，`audit` 查交付风险。 |
| `fail-on` | `error` | 体检失败阈值，接受 `error`、`warn`、`info`、`never`。 |
| `strict` | `false` | `true` 时体检使用 `warn` 阈值，优先于 `fail-on`。 |
| `report` | `md` | `md` 或 `json`，决定报告文件格式。 |
| `no-fail` | `false` | `true` 时检查不通过也不让步骤失败。 |

| output | 说明 |
| --- | --- |
| `total` | 参与检查的 OOXML 文件数。 |
| `complete` | 带完整标识（Label + ContentProducer + ProduceID）。 |
| `incomplete` | 有 AIGC 属性但 JSON 非法或缺字段。 |
| `missing` | 没有可读的 AIGC 属性。 |
| `broken` | 不是可读的 OOXML 包。 |
| `ok` | `check` 在所有文件标识完整时为 `"true"`。`audit` 在没有 finding 达到失败阈值时为 `"true"`。 |

`audit` 模式下，`total / complete / incomplete / missing / broken` 按每份文件的 AIGC 标签状态归类，`ok` 按 `fail-on` / `strict` 阈值判定。v1.4 的体检执行 17 条规则，新增 `LNK-002`、`HID-003` 和 `MACRO-002`。`audit-2` JSON 中的 `bySeverity`、`byRule`、`byDirectory` 分别提供级别、规则与首层目录统计。规则见 [audit.md](audit.md)。

Action 的 `report` 输入接受 `md` 和 `json`。需要 HTML artifact 时，在包含 CLI 的工作区另跑 `node cli.mjs audit ./deliverables --report aigc-label-report.html`，并归档该文件。

`@v1` 跟踪最新 1.x；需要完全可复现就锁到已发布的具体版本。

报告字段与 `status` 枚举见 [report-schema.md](report-schema.md)，
标识检查样例与退出码见 [report.md](report.md)，体检规则和示例见 [audit.md](audit.md)。
