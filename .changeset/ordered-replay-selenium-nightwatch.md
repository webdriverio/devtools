---
'@wdio/selenium-devtools': minor
'@wdio/nightwatch-devtools': minor
'@wdio/devtools-backend': patch
---

Replay network now replays in the recorded order on Selenium and Nightwatch too, when the preserved run recorded it (`recordOrder: true`). Before each test command, the `fetch` / XHR answers, timers, animation frames and clicks the failed run's page saw before that command are released one at a time in that order, so a failure caused by the order its page saw things in fails on every replay. Selenium releases them just before the command's first request to the driver, Nightwatch in its command queue just before the command runs; a wait also releases what the page saw while it waited. New `pnpm demo:selenium:race` and `pnpm demo:nightwatch:race` examples run the race test on each. With `recordOrder`, a command's row now starts once its place in the page's order is taken, and a retried or polled row keeps its first attempt's place along with its start, so Compare places each answer on the same side of a step in the recorded run and in its replay. A Selenium command that waits on the page (a `driver.wait` poll, or a lookup under an implicit wait) also records where the page was when it returned, and its replay releases what the page saw while it ran only up to there.
