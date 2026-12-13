---
'@wdio/devtools-service': patch
'@wdio/selenium-devtools': patch
'@wdio/nightwatch-devtools': patch
'@wdio/devtools-app': patch
'@wdio/devtools-backend': patch
---

In a replayed rerun, each network row whose response the adapter served from the preserved run's recording carries `replayed: true`; a request it let through to the server does not. The Compare tab's network section marks those requests `replayed`, with a title saying the request was answered from the baseline's recording, and the Network tab's request details list them as served from the baseline's recording. Nightwatch marks them only with its `bidi: true` option, since without it its network rows do not come from WebDriver BiDi. A saved trace keeps the mark. A request that differs only because it reached the server, such as a page load in Chrome or Edge, is then told apart from one the recording answered.
