// 报告中的文档内容只进入文本和带引号的属性，筛选直接使用已渲染的 DOM。
const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const escape = (value) => String(value).replace(/[&<>"']/g, (character) => ESCAPES[character])
const LEVELS = ['error', 'warn', 'info']

function table(headers, rows) {
  const head = headers.map((label) => `<th scope="col">${escape(label)}</th>`).join('')
  const body = rows.map((row) => `<tr>${row.map((value) => `<td>${escape(value)}</td>`).join('')}</tr>`).join('\n')
  return `<div class="table"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`
}

function filterOptions(options) {
  return '<option value="">全部</option>' + options.map((value) => {
    const label = escape(value)
    return `<option value="${label}">${label}</option>`
  }).join('')
}

export function formatAuditHtml(report, conclusion, boundary, fix, directoryOf) {
  const { counts, bySeverity, byRule, files, rules } = report
  const ruleRows = rules.filter(({ id }) => byRule[id]).map(({ id, severity, title }) => [id, severity, title, byRule[id]])
  const directories = Object.keys(report.byDirectory ?? {}).sort().map((key) => [key, report.byDirectory[key]])
  const details = files.map(({ path, status, findings }) => `
    <details data-directory="${escape(directoryOf(path))}">
      <summary><strong>${escape(path)}</strong> <span>${escape(status)} · <span class="finding-count">${findings.length}</span> 条明细</span></summary>
      ${findings.length ? `<ul>${findings.map(({ id, severity, title, detail }) => `
        <li data-rule="${escape(id)}" data-severity="${escape(severity)}">
          <strong>${escape(id)} · ${escape(severity)} · ${escape(title)}</strong><br>${escape(detail)}
        </li>`).join('')}</ul>` : '<p>没有要列出的 finding。</p>'}
    </details>`).join('')

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>OOXML 文档合规体检报告</title>
<style>
:root {
  color-scheme: light dark;
  --bg: #f4f6fa; --panel: #fff; --ink: #192637; --muted: #4b5c71; --line: #d6dee8;
  --pass: #12613e; --pass-bg: #e5f4eb; --fail: #9a2c25; --fail-bg: #ffefed;
  font: 16px/1.55 system-ui, sans-serif;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #121923; --panel: #1b2634; --ink: #eef3f9; --muted: #b8c6d7; --line: #3c4b5f;
    --pass: #ace9c8; --pass-bg: #1b3e32; --fail: #ffc5bd; --fail-bg: #582e30;
  }
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body { margin: 0; background: var(--bg); color: var(--ink); overflow-wrap: anywhere; }
main { max-width: 68rem; margin: auto; padding: clamp(1rem, 4vw, 2.5rem); }
h1 { font-size: clamp(1.65rem, 5vw, 2.5rem); line-height: 1.2; margin: .5rem 0; }
h2 { font-size: 1.2rem; margin: 0 0 .75rem; }
header p, summary span, footer { color: var(--muted); }
.badge { display: inline-block; border-radius: 2rem; padding: .3rem .8rem; font-weight: 650; }
.pass { color: var(--pass); background: var(--pass-bg); }
.fail { color: var(--fail); background: var(--fail-bg); }
section { margin: 1.25rem 0; padding: clamp(.75rem, 3vw, 1.5rem); background: var(--panel); border: 1px solid var(--line); border-radius: .65rem; }
.table { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; text-align: left; font-variant-numeric: tabular-nums; }
th, td { border-bottom: 1px solid var(--line); padding: .45rem .55rem; }
th { overflow-wrap: normal; }
.counts td:first-child, .rules td:nth-child(-n+2) { white-space: nowrap; }
@media (max-width: 30rem) {
  th, td { padding-inline: .35rem; font-size: .875rem; }
}
.filters { display: grid; grid-template-columns: repeat(auto-fit, minmax(8rem, 1fr)); gap: .75rem; margin-bottom: 1rem; }
.filters > div { min-width: 0; }
select, input { display: block; width: 100%; margin-top: .2rem; padding: .45rem; font: inherit; color: var(--ink); background: var(--panel); border: 1px solid var(--line); border-radius: .3rem; }
details { border-top: 1px solid var(--line); padding: .55rem .2rem; }
summary { cursor: pointer; }
summary span { font-size: .875rem; }
details ul { margin: .65rem 0; padding-left: 1.65rem; }
details li + li { margin-top: .5rem; }
footer p { margin: .3rem 0; }
</style>
</head>
<body>
<main>
  <header>
    <h1>OOXML 文档合规体检报告</h1>
    <span class="badge ${report.ok ? 'pass' : 'fail'}">${escape(conclusion)}</span>
    <p>扫描路径 <code>.</code> · <time datetime="${escape(report.generatedAt)}">${escape(report.generatedAt)}</time></p>
  </header>
  <section class="counts">
    <h2>级别汇总</h2>
    <p>文件 ${escape(counts.files)} 份，其中 ${escape(counts.clean)} 份没有 finding</p>
    ${table(['级别', '文件数（按最高级别归类）', 'Finding 数'], LEVELS.map((level) => [level, counts[level], bySeverity[level]]))}
  </section>
  <section class="rules">
    <h2>规则命中</h2>
    ${ruleRows.length ? table(['规则', '级别', '说明', 'Finding 数'], ruleRows) : '<p>无命中。</p>'}
  </section>
  <section>
    <h2>目录汇总</h2>
    <p>级别列按 finding 计数。</p>
    ${table(['目录', '文件数', '无命中', ...LEVELS], directories.map(([directory, row]) => [directory, row.files, row.clean, ...LEVELS.map((level) => row[level])]))}
  </section>
  <section>
    <h2>逐文件明细</h2>
    <div class="filters" id="filters" hidden>
      <div><label for="rule">规则</label><select id="rule">${filterOptions(ruleRows.map(([id]) => id))}</select></div>
      <div><label for="severity">级别</label><select id="severity">${filterOptions(LEVELS)}</select></div>
      <div><label for="directory">目录</label><select id="directory">${filterOptions(directories.map(([directory]) => directory))}</select></div>
      <div><label for="search">搜索</label><input id="search" type="search" placeholder="文件名或明细"></div>
    </div>
    <p id="no-results" role="status" hidden>没有符合条件的文件。</p>
    <div id="files">${details}</div>
  </section>
  <footer>
    <h2>边界声明</h2>
    <p>${escape(boundary)}</p>
    <p>${escape(fix)}</p>
  </footer>
</main>
<script>
const filters = document.getElementById('filters')
const rows = document.querySelectorAll('#files details')
const value = (id) => document.getElementById(id).value
function filterFiles() {
  const rule = value('rule'), severity = value('severity'), directory = value('directory')
  const query = value('search').trim().toLowerCase()
  let visible = 0
  for (const row of rows) {
    const matchFile = row.querySelector('summary strong').textContent.toLowerCase().includes(query)
    let visibleFindings = 0
    for (const hit of row.querySelectorAll('li')) {
      hit.hidden = Boolean((rule && hit.dataset.rule !== rule) || (severity && hit.dataset.severity !== severity) ||
        (!matchFile && !hit.textContent.toLowerCase().includes(query)))
      if (!hit.hidden) visibleFindings++
    }
    row.querySelector('.finding-count').textContent = visibleFindings
    row.hidden = Boolean((directory && row.dataset.directory !== directory) || (!visibleFindings && (rule || severity || !matchFile)))
    if (!row.hidden) visible++
  }
  document.getElementById('no-results').hidden = visible > 0
}
filters.addEventListener('input', filterFiles)
filters.hidden = false
</script>
</body>
</html>`
}
