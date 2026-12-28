---
'@wdio/devtools-app': minor
---

A live action names the locator it used or the address it opened (`click #login`, `url /checkout`). The dashboard's tabs, filters, tree rows, dividers, request rows and dialogs work from the keyboard and carry names for screen readers, and the light theme's text colours meet a 4.5 to 1 contrast. A running test's stop button shows a progress ring, a trace that is opening shows the player's outline, and the selected tab and filter slide into place; all motion is off when the system asks for reduced motion. The Source panel shows the recorded file read-only; typing in it changed what it showed.

The player's timeline redraws its action marks only when the actions change, not on every frame, which keeps playback smooth on traces with thousands of actions.
