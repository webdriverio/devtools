---
'@wdio/devtools-service': patch
---

Commands in a WebdriverIO Mocha run now carry the same test id as their test's row in the dashboard. WebdriverIO hands each test hook a copy of the Mocha test without its full title, so the service keyed commands on the bare test title while the reporter keyed the row on the full suite path. A per-test view the backend builds from those ids, such as a trace of one test, held none of the test's actions. Under Mocha's `parallelMode`, a test inside nested `describe` blocks still gets a different id, because WebdriverIO passes the hook only the innermost suite's title.
