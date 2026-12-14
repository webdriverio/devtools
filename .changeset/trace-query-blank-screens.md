---
'@wdio/devtools-trace-query': minor
---

Add `traceBlankScreens`: the actions whose screenshot is one flat colour, as runs of consecutive actions with the first and last `callId` and the colour. The bars along a phone's edges are left out, so an app that hides its window from screenshots (Android's `FLAG_SECURE`) shows up as a run of black screens, and so does a page that never rendered. The caller decodes the images through a function it passes in, as it resizes them for `traceScreenshot`. Each distinct image is read once, a long trace is sampled evenly up to 200 images so its end is checked too, and `traceSummary` carries the result within its budget when it is given one.
