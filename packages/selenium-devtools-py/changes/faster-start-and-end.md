---
patch
---

Start, read and end sooner: in live mode a click, typing or a read no longer waits for its row's screenshot, which is taken over WebDriver BiDi beside the test, while a page load still waits for its own; the session's setup messages no longer wait on Selenium's 0.1 s poll, a one-test run attached to an open dashboard no longer waits a second for its socket to close, `driver.quit()` in live mode no longer waits for the run's video to be encoded, and masking a large message costs a fraction of what it did.
