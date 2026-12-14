---
patch
---

An ordered replay now treats a find as waiting on the page when the implicit wait was set in the session's capabilities (`timeouts: { implicit }`), not only through `set_timeouts` / `implicitly_wait`. A later one still overrides the capability.
