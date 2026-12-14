---
'@wdio/devtools-service': patch
'@wdio/selenium-devtools': patch
'@wdio/nightwatch-devtools': patch
---

A strict ordered replay now checks a timer or animation frame it fires ahead of a click or typing command against the recording, as it checks every other event it releases, so a difference in what that event did is reported instead of passing as followed.
