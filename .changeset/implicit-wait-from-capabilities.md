---
'@wdio/selenium-devtools': patch
---

An ordered replay now treats a lookup as waiting on the page when the implicit wait was set in the session's capabilities (`timeouts: { implicit }`), not only through `setTimeouts`. Such a lookup gets what the recorded page saw while it waited, and its recording notes where it returned, as a lookup under a `setTimeouts` implicit wait already did. A later `setTimeouts` still overrides the capability.
