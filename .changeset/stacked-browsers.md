---
'@wdio/devtools-app': minor
'@wdio/devtools-backend': minor
'@wdio/devtools-service': minor
'@wdio/nightwatch-devtools': minor
'@wdio/selenium-devtools': minor
---

A run with several browsers at once shows them all: the one you follow in front, the others as title bars behind it. Point at a bar to see its page, click it and it slides into the front while its page fades in. The list of tests, the steps and the source go along. Passed ones leave, failed ones stay to be opened, and at the end the stack folds into the one you picked or the first failure.

A recording of another browser no longer takes over the page during such a run, and following a run in a small window no longer scrolls the page away. A page that a followed run opens takes the place of the one before once it has its styles, instead of flickering in without them.
