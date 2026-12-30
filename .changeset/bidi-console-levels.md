---
'@wdio/selenium-devtools': patch
'@wdio/nightwatch-devtools': patch
---

Keep the level of a console error or warning that WebDriver BiDi reports. BiDi names its levels `error` and `warn`, which the level mapping did not know, so the Selenium and Nightwatch adapters recorded every BiDi console error and warning as `log`: the dashboard's Console tab showed them as plain lines, and the Errors tab, a trace's error count and the trace query tools left them out.
