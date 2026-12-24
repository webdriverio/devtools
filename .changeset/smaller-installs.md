---
'@wdio/devtools-app': patch
'@wdio/devtools-script': patch
'@wdio/devtools-service': patch
'@wdio/nightwatch-devtools': patch
'@wdio/selenium-devtools': patch
'@wdio/elements': patch
---

Install less: the Selenium and Nightwatch adapters no longer depend on `webdriverio`, which saves 131 packages and 40 MB in a project that does not use it, and the published packages leave out their sources, tests and source maps.
