---
patch
---

The generated wire types add the fields strict replay uses: a page event's `dom` and `effects`, a command placement's `dom`, a preserved run's `networkReplayStrict`, and a rerun outcome's `strict` and `divergence` (`ReplayDivergence`). The adapter does not replay in order yet, so nothing it does changes.
