---
patch
---

Leave alerts to the test: the adapter turns on WebDriver BiDi, and a BiDi session dismisses every alert, confirm and prompt the moment it opens, so `driver.switch_to.alert` failed with `no such alert`. The adapter now sets `unhandledPromptBehavior` to `ignore` with it, unless your options set their own. An alert the test did not expect fails the command that meets it and is then dismissed, as WebDriver does by default.
