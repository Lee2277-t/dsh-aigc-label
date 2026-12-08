# 实现与验证

## 实现

- 手写 OOXML 包的读写：读中央目录取 part，改写后重新打包。不依赖任何 zip 库。
- 只改三个 part：`docProps/custom.xml`、`[Content_Types].xml`、`_rels/.rels`。其余原样复制，
  重算回填的缓存值、样式、图表都不受影响。
- 写入用临时文件 + 原子替换，中途失败不会留下半个损坏的交付物。
- 已有的其他自定义属性不动，`pid` 自动取下一个可用值。
- 核心逻辑在 [lib/core.js](../lib/core.js)，不依赖宿主包：插件入口（[index.js](../index.js)）、
  命令行（[cli.mjs](../cli.mjs)）和测试共用同一套实现，判定口径不会分叉。

## 验证

自动化行为测试，纯 JS 构造最小 OOXML 包，不需要 Office、网络或宿主依赖：

以下命令在仓库根目录执行：

```
node tests/behavior.test.mjs
# tests 41 · pass 41 · fail 0
```

覆盖：完整 / 缺字段 / 无标识 / 非 OOXML 四种结果，写入后读回校验、重复写入不叠加、
未触碰的 part 与其它自定义属性逐字节保留，文本 / JSON / Markdown 三种报告与退出码，
以及 composite Action 的 JSON → outputs 映射。
CI（[.github/workflows/ci.yml](../.github/workflows/ci.yml)）每次 push 都会跑这份测试，
并校验 `action.yml` 是合法 YAML、`examples/samples` 的 Markdown 报告与生成物未被改坏。

另外用 openpyxl / python-docx / python-pptx 生成的真实文件，打标后用同一批库重新打开：

```
✓ report.xlsx: 解析成功 · 10 part · Label=1 · Producer=12345678…
✓ memo.docx:   解析成功 · 18 part · Label=1 · Producer=12345678…
✓ deck.pptx:   解析成功 · 39 part · Label=1 · Producer=12345678…
```

同时校验：CRC 全部正确、`[Content_Types].xml` 已声明、`_rels/.rels` 已引用、
标识能被独立的 XML 解析器读出来。重复写入不会叠加属性。
