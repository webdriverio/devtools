---
'@wdio/devtools-service': minor
'@wdio/devtools-app': minor
'@wdio/selenium-devtools': patch
'@wdio/nightwatch-devtools': patch
---

A command that is still running now shows in the Actions list. In WebdriverIO a page load or click (`url`, `navigateTo`, `click`, `elementClick`) appears the moment it starts, marked running, and turns into its finished row with its duration when it ends, so a test whose first page takes seconds to load no longer shows an empty list until it has. A wait's row, which every adapter already sends when the wait starts, is marked running the same way. The WebdriverIO launcher also opens the dashboard window alongside the first test instead of before it, so the tests no longer wait for the window's browser to start.
