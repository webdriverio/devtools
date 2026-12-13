---
'@wdio/devtools-service': minor
'@wdio/devtools-backend': minor
'@wdio/devtools-script': minor
'@wdio/devtools-app': minor
---

The ordered replay engine can check a replay against its recording (strict mode): what the page looked like before each released event and each test command, what the page did between events, and that each event it released reached the page, reporting the first difference to the backend. Compare does not offer it yet; the dashboard's replays stay loose. With `recordOrder` on, each recorded event and command placement now carries a hash of the page's DOM (taken again only once the DOM changed, not for animation frames) and a short list of what the page did since the event before. An ordered replay's `Date` now reads the recorded page's date from the first released event on, rather than the replay's own.
