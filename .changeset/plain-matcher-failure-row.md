---
'@wdio/devtools-service': patch
---

A failing `expect` on a plain value, such as `expect(text).toContain('x')`, now shows as a red `expect.<matcher>` row at the `expect` call. Such a matcher is the bundled Jest one, which fires none of WebdriverIO's assertion hooks, and its error was taken for one an expect-webdriverio matcher had already recorded, so the Actions list showed no failure at all and Compare pointed at the command before it. This holds in Mocha, Jasmine and Cucumber steps, and for a failure that ends a test after the test caught an earlier matcher failure. The row carries the matcher's message, the expected value where the matcher reports one (Cucumber hands only the message), and a screenshot, unless a hook reloaded the session before the row was written. A passing `expect` on a plain value is still not recorded.
