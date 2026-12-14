---
'@wdio/devtools-service': minor
'@wdio/devtools-backend': minor
'@wdio/devtools-script': minor
'@wdio/devtools-app': minor
---

With `recordOrder` on, each recorded event and command placement carries a hash of the page's DOM (taken again only once the DOM changed, not for animation frames) and a short list of what the page did since the event before, so a replay can check the page against the recording. An ordered replay's `Date` now reads the recorded page's date from the first released event on, rather than the replay's own.
