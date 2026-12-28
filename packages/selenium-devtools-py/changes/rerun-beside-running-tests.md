---
patch
---

A test rerun from the dashboard while `pytest -n` is still running the others keeps its own result: each worker now says which rerun it belongs to, so the first worker's old report no longer replaces it.
