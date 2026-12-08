# 在 CI 里用（GitHub Actions）

仓库自带 composite Action（[action.yml](../action.yml)），别的仓库里直接：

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
见 [examples/ci-aigc-label.yml](../examples/ci-aigc-label.yml)。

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

报告字段与 `status` 枚举见 [report-schema.md](report-schema.md)，
Markdown / JSON 报告样例与退出码见 [report.md](report.md)。
