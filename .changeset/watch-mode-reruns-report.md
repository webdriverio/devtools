---
'@wdio/devtools-service': patch
---

Under WebdriverIO's watch mode (`wdio run --watch`), every run now reaches the dashboard, not only the first. Each rerun forks a new worker that attaches to the last run's browser session, and WebdriverIO hands that worker capabilities without the dashboard's address, so it reported nowhere. The launcher now also puts the address in the environment every worker it forks inherits, and a worker whose capabilities lack it reports there.
