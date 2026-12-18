---
'@wdio/devtools-app': minor
---

The test tree, now headed "Tests and actions", lists each test's actions under the test itself, in place of a separate Actions tab, so it is always clear which test ran a command. Each spec file is the top row, holding its suites; a test's commands and page loads sit under its row (a Cucumber step's under the step), placed by the test or step a command names, or else by the one running when it started, and a suite's hook actions sit above or below its tests as they ran. A test row shows its action count and time. The rows holding what is in view stay pinned at the top of the tree as it scrolls, at most three, the outer ones folding into one row, and clicking a pinned row scrolls back to it. The selected action's path, from its spec file down to the command, heads the browser preview. Actions of no test in the tree are listed apart under "Actions outside a test". The tree starts wider (440px) to fit them.

The Metadata tab moves to the bottom panel, beside Source, Log, Console, Network and Errors, in the live dashboard and the player alike.

In the trace player, every step starts open, and the steps holding the actions in view are pinned at the top of the tree the same way. With several traces open, the playing trace lists its actions under its own row in the trace list, and previous and next buttons under the list's summary step through the traces that opened.
