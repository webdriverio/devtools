---
'@wdio/devtools-app': patch
---

Compare lists the latest run's actions of its own test only, and all of them: a check recorded just after its test ended was missing, and a test running beside it could add its own. An element handed to a script by Selenium's Python bindings no longer reads as "args differ" for its session id alone.
