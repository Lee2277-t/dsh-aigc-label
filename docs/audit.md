# OOXML 交付前离线体检

`audit` 用于在交付前定位 Office 文件中的 AIGC 标识问题和可能随文件外发的内容。它用 Node 内置模块只读扫描本地文件，支持 `.docx`、`.xlsx`、`.pptx` 及启用宏的 `.docm`、`.xlsm`、`.pptm`。输入目录时递归查找。

`check` 只回答 AIGC 隐式标识是否存在、字段是否完整。`audit` 复用相同的标签状态，并用 17 条规则和可配置的失败阈值报告交付风险。两者的 JSON schema 分别为 `1.1` 和 `audit-2`。字段说明见 [报告 schema](report-schema.md)。

## 命令

```sh
node cli.mjs audit ./deliverables
node cli.mjs audit ./deliverables --report md --report-json audit.json
node cli.mjs audit ./deliverables --strict --report audit.md
node cli.mjs audit ./deliverables --report html > audit.html
node cli.mjs audit ./deliverables --report "体检报告.html"
node cli.mjs audit ./deliverables --rules META-001,CMT-001 --ignore CMT-001 --fail-on warn
```

| 选项 | 行为 |
| --- | --- |
| `--report text\|json\|md\|html` | 输出到 stdout，默认 `text`。 |
| `--report <路径>` | `.md` 写 Markdown，`.html` 写 HTML，其余后缀写 JSON。stdout 继续打印人读摘要。 |
| `--report-json <路径>` | 额外写一份 JSON，可与任何 `--report` 格式合用。 |
| `--fail-on error\|warn\|info\|never` | 到达哪一级即失败，默认 `error`。`never` 始终通过。 |
| `--strict` | 将阈值设为 `warn`，优先于同时传入的 `--fail-on`。 |
| `--min-severity info\|warn\|error` | 逐文件明细最低严重度，默认 `info`。汇总计数和通过状态仍使用全量命中。 |
| `--rules <编号列表>` / `--ignore <编号列表>` | 逗号分隔的白名单和豁免清单，豁免优先。 |
| `--no-fail` | 扫描完成后即使未通过也返回 0，报告里的 `ok` 仍是 `false`。 |

| 退出码 | 含义 |
| --- | --- |
| `0` | 没有达到失败阈值的 finding，或启用了 `--no-fail`。 |
| `1` | 有 finding 达到失败阈值。 |
| `2` | 用法或输入错误，例如未知选项、未知规则、路径不存在、没有支持的文件、报告路径指向源文件。 |

插件工具可用 `aigc_label_audit({ path, report: "md", failOn: "warn" })`。GitHub Actions 可用 `mode: audit`，由 `fail-on` 或 `strict` 决定门槛。见 [插件参数](cli.md) 和 [Action 说明](action.md)。

## 规则与处理方式

| 编号 | 级别 | 检查 | 证据 | 影响 | 怎么处理 |
| --- | --- | --- | --- | --- | --- |
| `AIGC-001` | error | `AIGC` 属性缺失或不完整，沿用 `check` 的字段判定。 | `status`、`missing`、`reason` | 缺少交付链路需要的标识和溯源字段。 | 按交付要求补标，使用有权使用的制作服务提供者编码，再用 `check` 验证。 |
| `AIGC-002` | error | 包读取失败，停止该文件的后续扫描。 | 读包错误原因 | 文件的标识和其他部件均无法检查。 | 确认文件格式与完整性，从原应用重导或重新获取文件。 |
| `META-001` | warn | `docProps/core.xml` 的作者和最后修改人。 | `fields` 中的字段名和值（最多 80 字符） | 可能暴露参与者姓名或账户名。 | 用文档检查器清除不对外的个人信息，再扫另存后的文件。 |
| `META-002` | warn | `docProps/app.xml` 的公司和经理。 | `fields` 中的字段名和值（最多 80 字符） | 可能暴露内部组织与人员。 | 检查文档高级属性，按交付约定删除或替换字段。 |
| `META-003` | info | `docProps/custom.xml` 中除 `AIGC` 外的自定义属性。 | `properties` 中的属性名和类型 | 可能携带内部编号、模板信息或业务数据。 | 在高级属性中复核自定义属性，清理不对外的项。 |
| `META-004` | info | `docProps/thumbnail.*` 存在。 | `parts` 部件名 | 预览图会随文件外发。 | 复核缩略图内容，关闭保存预览图后重导并复查。 |
| `REV-001` | warn | Word 主文档的修订标记，或 Excel 共享工作簿修订部件。 | `markers` 标记、`parts` 部件名 | 被删除或修改的内容可能随修订记录保留。 | 在交付副本中接受或拒绝 Word 修订，或清理 Excel 共享修订历史。 |
| `CMT-001` | warn | Word、Excel、PowerPoint 的批注部件。 | `parts` 部件名和可直接读到的去重 `authors` | 审阅意见及参与者可能被外发。 | 使用审阅功能核对并删除不对外的批注。 |
| `HID-001` | warn | Excel `hidden` 或 `veryHidden` 的工作表。 | `sheets` 中的表名和状态 | 隐藏表仍可携带完整数据。 | 显示并核对隐藏表，确认公式依赖后从交付副本移除不对外的数据。 |
| `HID-002` | info | PowerPoint 幻灯片列表或幻灯片部件中的隐藏标记。 | `count` 隐藏张数 | 放映中略过的页仍在包中。 | 在幻灯片浏览视图确认隐藏页并处理。 |
| `HID-003` | warn | Excel 工作表中 `hidden="1"` 或 `hidden="true"` 的行和列。跨度列按 `min` 到 `max` 计数。 | `sheets` 中的表名（无法解析时用部件名）、`hiddenRows` 和 `hiddenColumns` | 交付的表格可能含有被隐藏的行列数据。 | 在 Excel 中取消隐藏行或列，核对数据及公式依赖，从交付副本移除不对外的数据。 |
| `LNK-001` | warn | Excel 外链部件，以及任何 `.rels` 的外部关系。 | `parts` 和 `relationships` 的部件、类型与目标。HTTP(S) 只留协议和主机名，文件 URI 只留 `file:`。目标最多 120 字符。 | 可能暴露外部服务或引入无法离线复现的依赖。 | 检查工作簿链接、模板引用和超链接，按交付要求断开或改成允许的链接。 |
| `LNK-002` | warn | `.rels` 中 `TargetMode="External"` 的超链接或外链关系，目标为 `file:` URI、盘符绝对路径、UNC 或 `/Users/`、`/home/` 路径。 | `relationships` 内保留部件、类型和脱敏目标，如 `file:…` 或 `C:…`。 | 外发文件可能泄露本机目录，接收方也可能无法访问。 | 在 Office 中把目标改为可随交付物解析的相对链接，或删除外链后复查。 |
| `MACRO-001` | warn | `vbaProject.bin`、`macroEnabled` 内容类型或启用宏的扩展名。 | `parts` 部件名和 `extension` | 接收方可能遇到安全提示，文档可能包含可执行内容。 | 按交付约定复核宏；无需宏时另存为无宏格式并复查。 |
| `MACRO-002` | error | `.docx`、`.xlsx`、`.pptx` 含 `vbaProject.bin` 或显式声明 `macroEnabled` 内容类型。启用宏的扩展名继续按 `MACRO-001` 复核。 | `parts` 和文件的 `extension` | 文件内容与扩展名不符，可能被误改或篡改。 | 从可信源重新导出，在 Office 中另存为所需格式并复查。保留获准的宏时应使用相应的宏格式。 |
| `EMB-001` | warn | Office 嵌入目录及 Word 的 OLE 部件。 | `parts` 部件名 | 嵌入文件可能保留整份内部资料。 | 在文档中检查嵌入对象，移除不对外的对象或用批准的快照替换。 |
| `SIG-001` | info | `_xmlsignatures/*` 数字签名部件。 | `parts` 部件名 | 修改后签名可能失效。 | 保留签名原件，交付副本需要修改时按签署流程重新签名。 |

## 计数、豁免与误报

- `counts.files` 是扫描件数。`clean` 表示没有启用规则命中。其余文件按最高严重度各计入 `counts.error`、`counts.warn` 或 `counts.info` 一次。
- `bySeverity` 和 `byRule` 都按 finding 数计。每条规则在一个文件里汇总为一条 finding，所以同一文件可能贡献多条 finding。`rules` 是完整规则目录。
- `byDirectory` 按首层目录统计文件数、无 finding 的文件数和各级 finding 数，根目录用 `.`。文件、级别、规则和目录汇总均使用裁剪明细前的命中。
- 白名单和豁免会改变计数与通过状态。建议给 CI 中的豁免记录业务理由，如允许正常署名或保留签名。标签状态照常读取，读不了的包仍停止扫描。
- 作者、公司字段为空时，正文、批注、对象等仍可能含有身份信息。Office 另存、转换器和清理工具也可能重写 `core.xml`，因此应扫描最终交付副本。
- 外部关系、隐藏项和自定义属性可能是有意保留的。需要结合文档用途复核。作者列表只展示能直接提取的姓名；某些批注格式只带作者 ID。共享报告前请审查报告内容，其中可能含作者、公司和对象名称。

## 边界

基于 OOXML 部件的只读启发式扫描。扫描修订标记等结构信号，正文语义、图片、嵌入对象内容、宏代码及签名有效性由人工或相应工具复核。体检不提供法律意见，不自动修改源文件。普通旧版 Office 二进制格式、PDF、加密包和部分非标准 OOXML 写法超出覆盖范围。

## 实际输出

以下示例来自 `node examples/make-audit-samples.mjs` 生成的四份合成夹具。宏样例使用非可执行的占位部件和启用宏的内容类型。

### HTML

运行 `node cli.mjs audit examples/audit-samples --report audit.html` 后离线打开 `audit.html`。页面含门槛结论、各级别汇总、规则命中和目录汇总。展开对应文件即可看明细，也可按规则、级别、目录或关键词筛选明细。主题跟随浏览器的深浅色偏好，页面资源全部内联。

### Text

```sh
node cli.mjs audit examples/audit-samples --report text
```

```text
aigc_label_audit .
4 个 OOXML 文件 · 合规通过 1 · 有 error 2 · 只有 warn 1 · 只有 info 0 · 读不了 0
结论：未通过（fail-on: error）

  clean.docx（complete）
  hidden-sheet.xlsx（complete）
    ! HID-001 隐藏工作表：内部记录（veryHidden）
  leaky.docx（missing）
    ✗ AIGC-001 AIGC 隐式标识缺失或不完整：no custom.xml
    ! META-001 作者信息：dc:creator=示例作者，cp:lastModifiedBy=示例审阅人
    ! REV-001 未接受的修订：w:ins
    ! CMT-001 批注：word/comments.xml（作者：示例审阅人）
    ! LNK-001 外部链接：word/_rels/document.xml.rels http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink → https://example.invalid
  macro-deck.pptx（complete）
    ! MACRO-001 宏或启用宏的格式：ppt/vbaProject.bin，[Content_Types].xml
    ✗ MACRO-002 无宏扩展名与宏内容不符：.pptx 含宏信号：ppt/vbaProject.bin，[Content_Types].xml

基于 OOXML 部件的只读启发式扫描，不分析正文内容，不提供法律意见。修法：按规则核对原件，在 Office 中检查并处理后重新扫描。
```

### JSON

```sh
node cli.mjs audit examples/audit-samples/hidden-sheet.xlsx --report json
```

```json
{
  "schemaVersion": "audit-2",
  "tool": "aigc_label_audit",
  "generatedAt": "2026-12-08T17:46:11.891Z",
  "root": ".",
  "mode": "file",
  "failOn": "error",
  "ok": true,
  "counts": {
    "files": 1,
    "clean": 0,
    "error": 0,
    "warn": 1,
    "info": 0
  },
  "bySeverity": {
    "error": 0,
    "warn": 1,
    "info": 0
  },
  "byRule": {
    "HID-001": 1
  },
  "byDirectory": {
    ".": {
      "files": 1,
      "clean": 0,
      "error": 0,
      "warn": 1,
      "info": 0
    }
  },
  "rules": [
    {
      "id": "AIGC-001",
      "severity": "error",
      "title": "AIGC 隐式标识缺失或不完整"
    },
    {
      "id": "AIGC-002",
      "severity": "error",
      "title": "读不了 OOXML 包"
    },
    {
      "id": "META-001",
      "severity": "warn",
      "title": "作者信息"
    },
    {
      "id": "META-002",
      "severity": "warn",
      "title": "公司或经理信息"
    },
    {
      "id": "META-003",
      "severity": "info",
      "title": "自定义属性"
    },
    {
      "id": "META-004",
      "severity": "info",
      "title": "文档缩略图"
    },
    {
      "id": "REV-001",
      "severity": "warn",
      "title": "未接受的修订"
    },
    {
      "id": "CMT-001",
      "severity": "warn",
      "title": "批注"
    },
    {
      "id": "HID-001",
      "severity": "warn",
      "title": "隐藏工作表"
    },
    {
      "id": "HID-002",
      "severity": "info",
      "title": "隐藏幻灯片"
    },
    {
      "id": "HID-003",
      "severity": "warn",
      "title": "隐藏工作表行或列"
    },
    {
      "id": "LNK-001",
      "severity": "warn",
      "title": "外部链接"
    },
    {
      "id": "LNK-002",
      "severity": "warn",
      "title": "外部链接指向本机路径"
    },
    {
      "id": "MACRO-001",
      "severity": "warn",
      "title": "宏或启用宏的格式"
    },
    {
      "id": "MACRO-002",
      "severity": "error",
      "title": "无宏扩展名与宏内容不符"
    },
    {
      "id": "EMB-001",
      "severity": "warn",
      "title": "嵌入对象"
    },
    {
      "id": "SIG-001",
      "severity": "info",
      "title": "数字签名"
    }
  ],
  "files": [
    {
      "path": "hidden-sheet.xlsx",
      "status": "complete",
      "aigc": {
        "status": "complete",
        "parsed": {
          "Label": "1",
          "ContentProducer": "123456789012345678901234567",
          "ProduceID": "0123456789abcdef0123456789abcdef",
          "ContentPropagator": "123456789012345678901234567",
          "PropagateID": "0123456789abcdef0123456789abcdef"
        },
        "missing": [],
        "reason": null
      },
      "findings": [
        {
          "id": "HID-001",
          "severity": "warn",
          "title": "隐藏工作表",
          "detail": "内部记录（veryHidden）",
          "evidence": {
            "sheets": [
              {
                "name": "内部记录",
                "state": "veryHidden"
              }
            ]
          }
        }
      ]
    }
  ],
  "boundary": "基于 OOXML 部件的只读启发式扫描，不分析正文内容，不提供法律意见。"
}
```

### Markdown

```sh
node cli.mjs audit examples/audit-samples --report md
```

```markdown
# OOXML 文档合规体检报告

- 扫描路径：.
- 扫描时间：2026-12-08T17:46:12.082Z
- 结论：**未通过（fail-on: error）**
- 文件：4 份，其中 1 份没有 finding

## 级别汇总

| 级别 | 文件数（按最高级别归类） | Finding 数 |
| --- | ---: | ---: |
| error | 2 | 2 |
| warn | 1 | 6 |
| info | 0 | 0 |

## 规则命中

| 规则 | 级别 | 说明 | Finding 数 |
| --- | --- | --- | ---: |
| AIGC-001 | error | AIGC 隐式标识缺失或不完整 | 1 |
| META-001 | warn | 作者信息 | 1 |
| REV-001 | warn | 未接受的修订 | 1 |
| CMT-001 | warn | 批注 | 1 |
| HID-001 | warn | 隐藏工作表 | 1 |
| LNK-001 | warn | 外部链接 | 1 |
| MACRO-001 | warn | 宏或启用宏的格式 | 1 |
| MACRO-002 | error | 无宏扩展名与宏内容不符 | 1 |

## 逐文件明细

### clean.docx（complete）

没有要列出的 finding。

### hidden-sheet.xlsx（complete）

- [warn] HID-001 隐藏工作表：内部记录（veryHidden）

### leaky.docx（missing）

- [error] AIGC-001 AIGC 隐式标识缺失或不完整：no custom.xml
- [warn] META-001 作者信息：dc:creator=示例作者，cp:lastModifiedBy=示例审阅人
- [warn] REV-001 未接受的修订：w:ins
- [warn] CMT-001 批注：word/comments.xml（作者：示例审阅人）
- [warn] LNK-001 外部链接：word/\_rels/document.xml.rels http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink → https://example.invalid

### macro-deck.pptx（complete）

- [warn] MACRO-001 宏或启用宏的格式：ppt/vbaProject.bin，\[Content\_Types\].xml
- [error] MACRO-002 无宏扩展名与宏内容不符：.pptx 含宏信号：ppt/vbaProject.bin，\[Content\_Types\].xml

## 边界声明

基于 OOXML 部件的只读启发式扫描，不分析正文内容，不提供法律意见。
修法：按规则核对原件，在 Office 中检查并处理后重新扫描。
```
