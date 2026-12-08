# 跑一遍看差异（before / after）

[examples/samples/](../examples/samples/) 里有两个纯 JS 生成的最小 OOXML（各不到 2 KB）：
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
