---
'@wdio/nightwatch-devtools': patch
---

The filmstrip no longer holds its poll for a Nightwatch command that never calls back from the driver, such as `browser.element()`, `actions()` or a custom command that never calls its `done` callback. A driver window now opens only for input commands, commands the trace maps to an action, and known driver reads.
