---
patch
---

The generated wire types carry a preserved test's rerun outcomes (`RerunOutcome`, `RerunOutcomes`, `PreservedAttempt.rerunOutcomes`), which the dashboard reads to tell a replayed rerun from a live one. The adapter does not use them.
