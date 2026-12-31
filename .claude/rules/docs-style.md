---
paths:
  - "README.md"
  - "packages/*/README.md"
  - "examples/**/*.md"
  - "packages/conformance/src/features.ts"
  - "packages/conformance/src/capability-reasons.ts"
---

# Documentation style

Scope: the READMEs in this repo, and the webpage mirror in `webdriverio/webdriverio` under `website/docs/devtools/**`.

## Rules

- One owner per fact. The page named in the page-ownership table below owns a topic; any other page gets one sentence and a link. Why: 31 of 53 options were repeated across 2-4 pages and drifted into contradictions.
- The webpage Reference (`/docs/devtools/reference`) owns the full option table. Adapter pages list only adapter-only options and link to Reference for the rest. The README `#### Options` tables mirror Reference and are kept in sync with it. Why: any other repeated table is a second copy that drifts.
- Table cells are 25 words or fewer. A longer note moves into prose on the owning page. Why: long cells bury the table's shape.
- Front-load each page: the first paragraph says what it is, who it is for and when to use it. Then steps, then options, then limits. Why: readers and agents decide from the opening paragraph.
- Caveats leave the steps. Put edge cases in a final `## Limits` section as bullets. No footnote markers in prose. Why: a caveat inside a step misleads the common case.
- No implementation detail in user docs: no repo file paths, internal symbol names, round-trip counts, hook ordering, conformance-suite talk or timing diagnostics. State the observable behaviour and what the user must do. Why: these details drift with the code and help no user. Maintainer detail belongs in the package CLAUDE.md or ARCHITECTURE.md.
- Sentences are 30 words or fewer. Cut hedging filler. Why: long hedged sentences cost tokens and hide the claim.
- Headings are unique within a page and name the task or concept. No "see above" or "as described earlier". Why: a fetched page must stand alone, and duplicate slugs break anchors.
- A webpage is 3,000 words or fewer, and an agent-fetched page is about 10k tokens or fewer. Why: agents fetch whole pages; the old selenium page was about 20k tokens.
- Capability reasons and labels are 25 words or fewer, with no file paths, symbol names or footnote numbers. Why: they render as table footnotes that readers scan.
- Verify every claim against source code before writing it. Existing docs are suspect. Why: the audit found docs that contradicted the code on Nightwatch per-test slicing.
- Keep Docusaurus syntax (frontmatter, `:::` admonitions, `<Tabs>`). Never edit text between `capability-matrix:*:start` and `:end` markers; the generator owns it. Why: the next `pnpm docs:capabilities --website` overwrites hand edits.

The failure this prevents: a 42k-word DevTools docs section where 31 of 53 options were repeated across up to four pages and drifted into contradictions.

## Page ownership

Website pages are under `/docs/devtools`. The README section mirrors the same topic.

| Topic | Owning page | README section |
|---|---|---|
| Options, all adapters | `reference` | `#### Options` |
| Getting started | `getting-started` | `## Quick Start` |
| Live dashboard, reruns, console logs, metadata, TestLens | `dashboard` | `### Execution Controls`, `### Real-Time Visualization` |
| Trace mode and trace zip | `wdio/trace-mode` | `### Trace mode (trace.zip)` |
| Trace player | `trace-player` | `#### Viewing traces` |
| Screencast | `wdio/screencast` | `### Session Screencast` |
| Network logs and BiDi capture | `wdio/network-logs` | `### BiDi capture` |
| Preserve and rerun | `wdio/preserve-and-rerun` | `### Preserve & Rerun (Compare)` |
| Password masking and secret redaction | `masking` | `### Password masking`, `### Secret redaction` |
| Mobile | `mobile` | `#### Mobile testing` |
| Allure | `allure` | none |
| OpenTelemetry | `opentelemetry` | none |
| Adapter support and limits | `cross-framework` | `### Multi-Framework Support`, generated tables |
| WebdriverIO adapter | `wdio` | `## Configuration` |
| Selenium JavaScript adapter | `selenium` | `## Selenium Integration` |
| Selenium Python adapter | `selenium-python` | `## Python Integration` |
| Nightwatch adapter | `nightwatch` | `## Nightwatch Integration` |
| Debugging a failure with a coding agent | `debug-webdriverio-tests#hand-a-failure-to-a-coding-agent` | none |
