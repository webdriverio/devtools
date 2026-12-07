---
'@wdio/devtools-service': patch
---

A failing `expect` on a plain value, such as `expect(text).toContain('x')`, now shows as a red `expect.<matcher>` row at the `expect` call. Such a matcher is the bundled Jest one, which fires none of WebdriverIO's assertion hooks, and its error was taken for one an expect-webdriverio matcher had already recorded, so the Actions list showed no failure at all and Compare pointed at the command before it. The row carries the matcher's message, the expected value where the matcher reports one, and a screenshot. A passing `expect` on a plain value is still not recorded.
