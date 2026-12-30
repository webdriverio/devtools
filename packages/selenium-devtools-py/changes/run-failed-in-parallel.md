---
minor
---

Rerun the failed tests in parallel. "Run N failed" in the dashboard starts one pytest process per suite with a failed test, up to 3 at once, with no need for pytest-xdist. Set the number with `devtools_parallel`, `--devtools-parallel`, `enable(parallel=...)` or `DEVTOOLS_PARALLEL`.
