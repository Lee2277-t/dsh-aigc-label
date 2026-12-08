# English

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
- `aigc_label_audit` checks Office packages offline for labels, metadata, comments,
  revisions, hidden content, external links, macros, embedded objects and signatures.
  Run `node cli.mjs audit ./deliverables --report md` or set `mode: audit` in the
  Action for a read-only heuristic report. See [audit.md](audit.md).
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
Report schema: [report-schema.md](report-schema.md).
Changelog: [../CHANGELOG.md](../CHANGELOG.md). License: MIT.
