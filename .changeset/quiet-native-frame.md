---
'@wdio/nightwatch-devtools': patch
'@wdio/selenium-devtools': patch
---

Reuse the parsed native element list and accessibility text when consecutive Nightwatch or Selenium captures read identical page source, including the first read after a test boundary. Each capture still reads the source and takes its own screenshot in order.
