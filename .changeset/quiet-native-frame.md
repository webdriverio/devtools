---
'@wdio/nightwatch-devtools': patch
'@wdio/selenium-devtools': patch
---

Skip a redundant mobile page-source read when a Nightwatch or Selenium test starts with a read on the same native screen. A fresh screenshot must match the previous test's final frame before its elements and accessibility text can be reused.
