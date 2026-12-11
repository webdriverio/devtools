---
'@wdio/devtools-service': patch
---

On WebdriverIO 9 and 10.0, an element command such as `click` or `setValue` that WebdriverIO retried after a stale element, or after waiting for the element to become interactable, is now one row with the outcome the test got. Before, the failed first attempt closed the command's row with its error and the retry added a second row, so a test that passed read as failed in the trace. A retry that fails too still shows as one failed row, with the arguments the test passed, such as the value of a `setValue`. WebdriverIO 10.2 and later were not affected.
