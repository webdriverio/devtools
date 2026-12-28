---
patch
---

A `WebDriverWait` that times out without a message of its own is listed once on
the Errors tab, with what it waited for. The test's copy of the error carried
only chromedriver's native stack, so it was listed as a second failure.
