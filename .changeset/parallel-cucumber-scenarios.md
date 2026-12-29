---
'@wdio/devtools-service': patch
'@wdio/devtools-backend': patch
'@wdio/nightwatch-devtools': patch
'@wdio/selenium-devtools': patch
---

WebdriverIO Cucumber scenarios that run at the same time keep their actions apart on the live dashboard. They share their step definitions, so a scenario could list another one's actions, and Preserve & Rerun on one stored the actions of every scenario using the same steps, even with a single worker.
