---
'@wdio/devtools-app': patch
'@wdio/devtools-backend': patch
---

The Compare tab reads a preserved test's reruns for you. The backend records how the latest replayed and the latest live rerun against a baseline ended, and Compare shows the reading under Latest run once both have finished, for example "Failed when replayed, passed live: the recorded data caused it." After only one, it names the rerun to try next. Only reruns started from the dashboard count: a run started from a terminal records nothing, and neither does a rerun started while that test is still running, since the stopped attempt's ending could not be told from the rerun's own. Starting or finishing a rerun no longer moves the dashboard's selection to its test; preserving a test still selects it.
