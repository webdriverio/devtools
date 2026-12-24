---
'@wdio/selenium-devtools': minor
'@wdio/devtools-backend': minor
---

A run its runner splits over workers (Mocha and Cucumber `--parallel`, Jest, Vitest) shares one dashboard, which stays open when the workers end. Each worker used to open one of its own. A test rerun from that dashboard starts with the run's own command; it used to start the runner's worker script, which ran nothing.
