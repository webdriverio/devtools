---
'@wdio/devtools-app': minor
'@wdio/devtools-trace-query': minor
---

A trace zip another test tool wrote now has the page's accessibility tree, built from the DOM snapshots that tool records at each action. `traceSnapshot` returns it with a `→ <locator>` on each control and heading, so its `locator` and `text` filters work as on a devtools trace, and the player's A11y tab shows it. Each action shows the page after it; an action with no capture of its own, such as a fixture or closing the context, shows the latest earlier one.
