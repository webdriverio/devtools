---
patch
---

Capture a run the dashboard's Rerun starts when the original run opted in through `DEVTOOLS_PORT` or `DEVTOOLS_ENABLE`. The backend starts a rerun with its own environment, which does not hold those variables, so the rerun captured nothing and the dashboard reported "Run exited before reporting". A process the backend started for a rerun now counts as opted in; an explicit `devtools = false` still wins.

A later `enable()` call, such as one in a fixture after the plugin has already enabled capture, now adds its `mask_selectors`, `secrets` and `mask_inputs=True` to the running capture instead of being ignored, so a rerun redacts and masks what the original run did. It never turns masking off.
