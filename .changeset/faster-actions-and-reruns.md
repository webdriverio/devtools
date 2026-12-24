---
'@wdio/devtools-service': patch
'@wdio/selenium-devtools': patch
'@wdio/nightwatch-devtools': patch
'@wdio/devtools-app': patch
'@wdio/devtools-backend': patch
---

Spend less time per command. In live mode WebdriverIO, Selenium and Nightwatch take each command's screenshot over WebDriver BiDi beside the test, so a click, typing or a read no longer waits for it; a page load still waits for its own, so every page has a picture. Trace mode no longer waits a fixed time after each click and page load but until the page has loaded. In trace mode Selenium and Nightwatch no longer take a second screenshot of every command, which the trace never showed. The fixed waits at the start and end of a Nightwatch spec file are gone, and a Selenium rerun ends with its test instead of up to 12 seconds later. The dashboard applies a burst of updates in one render and lays out only the actions in view.
