---
'@wdio/devtools-service': patch
---

A `$` refused for matching several elements no longer marks the command before it as failed too, and a matcher given its own options (`toHaveText('x', { wait })`) on an element that never appears is one row naming that element, not a second row with the previous element's selector.
