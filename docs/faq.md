# 常见问题

## Office 里看不到标识，是不是没写进去？

不是。隐式标识在 OOXML 包的 `docProps/custom.xml` 里，Office 界面不显示；用
`aigc_label_check` 扫一遍，或看报告里的 `evidence.customPart` / `property` 字段确认。
字段含义见 [report-schema.md](report-schema.md)。

## 写入被拒绝，提示缺 `producer`？

`ContentProducer` 是你在备案链路里拿到的 27 位编码，插件不内置任何人的。没配置就拒绝
写入，不猜、不生成一个看起来像的。原因见 [limits.md](limits.md) 的「两个刻意的取舍」。

## `ReservedCode1/2` 为什么留空？

官方算法要接入单发放的私钥，本地链路算不出可验签的值；填一个本地随机值只是让字段看起来
非空，在构造上不可能被校验。详见 [limits.md](limits.md)。

## 报告里 `ok: false`，但命令行退出码是 0？

用了 `--no-fail`。它只放宽退出码，报告的 `ok` 仍如实为 `false`，合规流水线建议不要用。
见 [report.md](report.md)。

## `--report md` 和 `--report json` 怎么选？

给人读、贴进合规或交付记录用 `md`；给 CI 或看板解析用 `json`。两者由同一份报告渲染，
计数不会分叉。字段定义见 [report-schema.md](report-schema.md)。

## 能先看会改哪些文件、不落盘吗？

能。`write` 加 `--dry-run` 只报告将处理的文件，不改动任何内容：

```
node cli.mjs write D:\deliverables --producer <27 位编码> --dry-run
```

见 [cli.md](cli.md)。

## 检测侧会认可这份标识吗？

不保证。本地算不出可验签的预留码；若检测侧按「四项齐全」判定，本地产物会被判为不完整。
这条边界同时写在每份 Markdown 报告末尾，见 [limits.md](limits.md)。

## 为什么体检默认遇到作者信息还能通过？

作者信息是 `warn`，默认门槛为 `error`。允许公开署名的交付件可以通过门槛，同时在报告中保留字段和证据。将作者信息纳入失败条件时用 `--strict`。

## 体检能自动清理作者、批注、宏或隐藏内容吗？

体检只读并给出命中部件。先保留原件，对交付副本用 Office 的文档检查器和相应应用的审阅工具处理，再重新扫描。各规则的处理方式见 [audit.md](audit.md)。

## 为什么明细里没有警告，CI 还是失败了？

`--min-severity` 只裁剪逐文件明细。`--fail-on` 按启用规则的完整命中情况判断，`bySeverity` 和 `byRule` 也使用完整计数。
