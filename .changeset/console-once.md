---
'@wdio/devtools-service': patch
'@wdio/nightwatch-devtools': patch
'@wdio/selenium-devtools': patch
---

List each page console line once. With WebDriver BiDi delivering the page's console (always in WebdriverIO, with `bidi: true` in Nightwatch), the injected collector's copy of the same lines was recorded too, so the Console tab, the Errors tab, a trace's error count and the trace query tools showed every console line twice. Once BiDi has delivered a console line, the collector's copies of that line and later ones are skipped; lines the collector caught before then are kept. BiDi's lines now keep each argument's value, so a logged object shows its fields rather than `Object(2)` in Selenium and Nightwatch or its BiDi encoding in WebdriverIO. In Selenium, which already skipped the copy, an uncaught page error alone no longer turns the copy off.
