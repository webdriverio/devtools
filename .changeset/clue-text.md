---
'@wdio/devtools-app': patch
'@wdio/devtools-trace-query': patch
---

The likely cause of a failure quotes the page's message without the sign that closes it, and an expected value printed over several lines in single quotes is read whole. A text of several lines, which WebdriverIO's matchers print as a diff, is shown as Expected and Received, and has a likely cause like any other.
