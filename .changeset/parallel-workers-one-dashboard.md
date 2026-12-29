---
'@wdio/devtools-app': minor
'@wdio/devtools-backend': minor
'@wdio/nightwatch-devtools': minor
---

Tests that run at the same time share one dashboard without mixing: each command, page load and request stays under the test that ran it, and the browser preview, its page included, follows the selected test's own worker. Nightwatch's `test_workers`, as child processes or threads, report into the dashboard of the run that started them; each used to count as a run of its own and clear the others. Scenarios of a Cucumber `--parallel` run are captured, live and in trace mode; they used to leave nothing. Rerunning one test while others are still running no longer leaves those on their spinner, and a rerun under `test_workers` uses the config the run was started with.
