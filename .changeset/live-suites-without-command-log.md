---
'@wdio/devtools-service': patch
---

Keep the live dashboard updating through a long run on a mobile device. The test tree the service sends on every test event carried WebdriverIO's log of each test's commands, a full-screen screenshot after every native action among them, so it grew with the run until the dashboard server refused it and the dashboard stopped at the first test. The tree now leaves that log out.
