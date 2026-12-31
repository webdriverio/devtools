---
'@wdio/devtools-service': patch
'@wdio/selenium-devtools': patch
'@wdio/nightwatch-devtools': patch
'@wdio/devtools-backend': patch
---

Title an element command in a trace by its element when it has no arguments or is given only options. A wait such as `$('#flash').waitForExist({ timeout: 5000 })` was titled `Element.waitForExist("{"timeout":5000}")` in the trace player, the trace query tools and the trace transcript; it now reads `Element.waitForExist("#flash")`, and `$('#go').click()` reads `Element.click("#go")` instead of `Element.click()`. A value argument, such as the number given to `setValue`, still titles the command.
