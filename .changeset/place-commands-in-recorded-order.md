---
'@wdio/selenium-devtools': minor
'@wdio/nightwatch-devtools': minor
---

With `recordOrder` on, Selenium and Nightwatch now place each test command in the page's recorded event order, as the WebdriverIO service does: one page call just before the command runs reads how far the page had got, and the command's row carries it. Selenium reads it in front of the command's first request to the driver; Nightwatch reads it in its command queue, right before the command runs. Commands on an open alert are not placed, since a page call would dismiss the alert. With the option off, no page call is added.
