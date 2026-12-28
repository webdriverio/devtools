---
'@wdio/devtools-service': patch
---

A failed browser command is listed once on the Errors tab, and only its own row is marked as failed. The test's copy of the error kept WebdriverIO's `when running "..."` text, so it was listed as a second failure and, for a command such as `browser.elementClick`, marked the step before it as failed too.
