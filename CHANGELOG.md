# Changelog

本项目遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。日期按 UTC 记录。

## 1.4.0 — 2026-12-09

### Added

- CLI 体检可将自包含 HTML 报告输出到 stdout 或写入 `.html` 文件。报告含目录汇总、可折叠明细和本地筛选。
- 体检规则增至 17 条，新增本机外链（`LNK-002`）、隐藏工作表行列（`HID-003`）及无宏扩展名与宏内容不符（`MACRO-002`）。

### Changed

- 体检 JSON 升级为 `audit-2`，新增 `byDirectory`，并以 `.` 表示扫描根路径。文件路径仍为相对路径。

## 1.3.0 — 2026-12-09

### Added

- `audit` CLI 和 `aigc_label_audit` 插件工具，提供 14 条只读、离线 OOXML 体检规则，输出 text、Markdown 或 `audit-1` JSON。
- 体检失败阈值、规则白名单与豁免、严重度明细过滤，以及可复现的体检样例和行为测试。
- composite Action 新增 `mode: audit`、`fail-on`、`strict`；`ok` 按体检阈值判定，AIGC 状态计数沿用原有 outputs。

### Changed

- 标识检查与体检共用标签状态判定。AIGC 属性值为 JSON `null` 时报告缺失字段。

## 1.2.0 — 2026-12-08

### Added

- **`--report md`**：`check` / `write` 都能输出可直接贴进合规、交付记录的 Markdown 报告
  （标题、扫描时间、汇总表、逐文件明细与判定依据、边界声明）。插件侧对应
  `aigc_label_check({ report: "md" })`，与 CLI 共用同一套渲染器。
- **`--report-json <路径>`**：在 Markdown / 人读摘要之外额外写一份 JSON，只扫一遍目录，
  方便 CI 同时拿人读报告和机器计数。
- **composite GitHub Action**（根目录 `action.yml`）：别的仓库写
  `uses: Lee2277-t/dsh-aigc-label@v1` 即可扫目录、产出 `aigc-label-report.md|json`、
  把报告贴进 job Step Summary，并输出 `total` / `complete` / `incomplete` / `missing` /
  `broken` / `ok`。支持 `no-fail` 只出报告不让 job 变红。
- `examples/ci-aigc-label.yml`：可直接复制的 workflow 示例（含 artifact 归档）。
- `examples/make-samples.mjs` 与 `examples/samples/`：纯 JS 生成的最小 OOXML 前后对照
  （无标识 docx / 完整标识 pptx），可复现，用来跑「看差异」。
- 行为测试从 29 项增至 41 项：Markdown 报告结构、表格转义、`--report md` 退出码、
  `--report-json`、`write --report md` 与 Action outputs 映射。

### Changed

- `--report <路径>` 现在按扩展名决定格式：`.md` 写 Markdown，其它写 JSON（原有 `.json`
  行为不变）；`--report md` 打到 stdout。
- `docs/report-schema.md` 补充 Markdown 报告与 `--report-json` 说明。

## 1.1.0 — 2026-12-08

### Added

- 29 项行为测试（纯 JS 构造 OOXML，不依赖 Office / 网络 / 宿主依赖）。
- `--report json`：机器可读报告（计数、逐文件状态、判定依据字段）与稳定 schema。
- `docs/report-schema.md`。
- GitHub Actions CI：语法检查 + 行为测试。
- bug / 功能建议 issue 模板。

## 1.0.0 — 2026-12-07

### Added

- `aigc_label_check` / `aigc_label_write` 两个工具：查验、写入 `docProps/custom.xml` 里的
  AIGC 隐式标识，写入后读回校验。
- `cli.mjs` 命令行入口与 `--dry-run`。
- 手写 OOXML 包读写，不依赖 zip 库；写入用临时文件 + 原子替换。
- 服务提供者编码不内置、`ReservedCode1/2` 留空的两个刻意的取舍。
