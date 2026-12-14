---
'@wdio/devtools-app': patch
---

Compare no longer marks `order` or `answer order` on the requests a replay without a recorded order answered. Such a replay answers each recorded request as soon as the page asks, so their timing and rank always moved and the marks were noise. Those requests no longer show a rank either; requests that still reached the server keep both marks and their ranks.
