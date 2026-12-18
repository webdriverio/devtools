---
'@wdio/devtools-backend': patch
'@wdio/devtools-service': patch
'@wdio/selenium-devtools': patch
'@wdio/nightwatch-devtools': patch
'@wdio/elements': patch
---

The page's accessibility tree no longer gives an input whose `type` is named like a built-in object property, such as `__proto__`, a role it does not have: it is a textbox, as any other unknown type is. The tree used to show it as `[object Object]`.
