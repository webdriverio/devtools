---
'@wdio/devtools-service': minor
'@wdio/devtools-backend': minor
'@wdio/devtools-script': minor
'@wdio/devtools-app': minor
---

Compare gains Replay strict for a baseline that recorded its order (`recordOrder: true`, WebdriverIO) with this release or later. It replays in the recorded order and checks every step against the recording: what the page looked like before each released event and each test command, what the page did between events, and that each event it released reached the page. At the first difference Compare shows where, such as "The page after answer GET /settings differs from the recording", in place of the rerun's pass or fail; the rest of the run replays without checks. With `recordOrder` on, each recorded event and command placement now carries a hash of the page's DOM (taken again only once the DOM changed, not for animation frames) and a short list of what the page did since the event before. An ordered replay's `Date` now reads the recorded page's date from the first released event on, rather than the replay's own.
