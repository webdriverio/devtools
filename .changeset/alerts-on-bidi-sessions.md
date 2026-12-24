---
'@wdio/selenium-devtools': patch
---

Leave alerts to the test. The plugin turns on WebDriver BiDi, and a BiDi session dismisses every alert, confirm and prompt the moment it opens, so `driver.switchTo().alert()` failed with `no such alert`. The plugin now sets `unhandledPromptBehavior: 'ignore'` with it, unless your capabilities set their own. An alert the test did not expect fails the command that meets it and is then dismissed, as WebDriver does by default.
