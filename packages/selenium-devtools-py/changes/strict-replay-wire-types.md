---
patch
---

The generated wire types add the page footprints a replay checks: a page event's `dom` and `effects`, a command placement's `dom`, and `ReplayDivergence`, where a replay first left its recording. The adapter compares no pages, so nothing it does changes.
