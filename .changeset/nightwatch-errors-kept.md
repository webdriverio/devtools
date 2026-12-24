---
'@wdio/nightwatch-devtools': patch
---

A test that failed by throwing, with no command or assertion failing, keeps its error: the dashboard tells it and the trace marks the test failed. `sendKeys` and `setPassword` name the element they type into, a locator given as `(using, selector)` is recorded as the selector in the dashboard and the trace, Appium's strategies included, and a failed assertion's expected value no longer repeats the locator.
