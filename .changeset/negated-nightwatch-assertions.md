---
'@wdio/nightwatch-devtools': patch
---

A trace now holds Nightwatch's negated assertions, such as `assert.not.visible('#banner')` and `verify.not.selected('#terms')`. The dashboard listed them, but the trace left them out.
