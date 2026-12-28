---
'@wdio/devtools-app': patch
'@wdio/devtools-trace-query': patch
---

A Selenium command chained to a lookup that found nothing, such as `driver.findElement(By.id('x')).click()`, is one failure in the Errors tab, the trace player and `wdio-trace-summary`. The lookup and the command fail with the same error and were listed as two.
