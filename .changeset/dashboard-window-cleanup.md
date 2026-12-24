---
'@wdio/nightwatch-devtools': patch
'@wdio/selenium-devtools': patch
---

Remove the dashboard's Chrome and its temporary profile when a live run ends. Each run left the profile, tens of megabytes, in the temp folder, and on macOS Selenium also left a Chrome without a window running. Nightwatch opens the dashboard in an installed Chrome or Chromium, as Selenium does; without one it prints the address to open.
