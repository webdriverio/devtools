---
patch
---

The generated wire types add the fields strict replay uses: a page event's `dom` and `effects`, a command placement's `dom`, a preserved run's `networkReplayStrict`, a rerun outcome's `strict` and `divergence` (`ReplayDivergence`), and the report a strict replay sends (`StrictReplayReport`) under the new `replayStrict` control scope. The adapter does not replay in order yet, so nothing it does changes.
