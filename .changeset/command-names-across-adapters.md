---
'@wdio/devtools-app': patch
'@wdio/devtools-backend': patch
'@wdio/selenium-devtools': patch
---

A live row from Selenium or Python takes the same icon and colour as the same step from WebdriverIO, and a page opened from Python shows its address. In a trace, a Selenium or Python action is titled by its locator or address (`Element.click("#save")`) rather than by nothing or by the driver's element reference.
