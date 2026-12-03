---
'@wdio/devtools-service': patch
---

In trace mode, a test's first command no longer reads the page again when only lookups and reads ran since the previous test's end-of-test capture and a fresh screenshot still matches that capture's frame; it reuses that frame. A wait, an `execute`, any other command, a session reload, or an end frame without a screenshot or without elements still triggers a new capture. The match is exact, so any pixel change, such as a blinking text caret in a focused field, still takes a new capture. On a native iOS session with an unchanged screen this saves one page-source read (about 0.6 to 0.8 s) for every test after the first.
