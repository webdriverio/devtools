---
'@wdio/nightwatch-devtools': patch
---

An ordered replay no longer times out a Nightwatch element read (`getText`, `getAttribute` and the like) whose element only appears after a recorded answer. Nightwatch retries such a lookup inside its own transport, so the replay now releases what the recorded page saw while the read waited, up to where the recorded read returned, which recording now notes on the row. A recording made before this keeps its reads where they were.
