---
'@wdio/devtools-trace-query': minor
---

Add the `wdio-trace-summary` command, which prints the facts of each failed test a trace records, with no network request and no model: the failed command with its expected and received values, the test source around it, the failed requests and the page's console errors, and the `npx --package @wdio/devtools-backend show-trace` command that opens the trace in the player. It reads a zip or a run's output folder, writes Markdown for a CI log, a job summary or a pull request comment, or JSON with `--json`, masks typed passwords and credential headers like the trace queries, keeps each failed test within `--max-chars` (4000 unless given) and the whole output within `--max-total-chars` UTF-8 bytes (900000 unless given, under GitHub's 1 MiB job summary limit), and exits 0 even when tests failed or a trace cannot be read, 2 for a bad option or no path (usage on stderr) and 1 if it crashes.
