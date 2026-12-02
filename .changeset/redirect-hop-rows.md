---
'@wdio/selenium-devtools': patch
'@wdio/nightwatch-devtools': patch
---

List each hop of a redirect chain as a network row of its own. A form submit that the server answers with a redirect now shows its `POST` with the 3xx status, then the page the browser loaded next, each with its own timing; before, the chain was one row showing only the page it landed on.
