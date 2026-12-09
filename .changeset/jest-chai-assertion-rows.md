---
'@wdio/selenium-devtools': minor
'@wdio/devtools-service': patch
'@wdio/nightwatch-devtools': patch
---

jest's global `expect` and chai assertions now show up as rows in the Actions list and the trace, passing and failing, as `node:assert` ones already did. A matcher's row is named after the call, such as `expect.toBe`, `expect.not.toBe` or `expect.resolves.toEqual`, and a chai row as `expect.equal`, `assert.equal` or `assert`. A failing row carries the library's message and the values it compared, so a test that failed on a jest or chai assertion no longer has a trace that reads as passed. An assertion on a value read from the page targets the element it came from. The libraries' own errors and console output are unchanged, and with `captureAssertions: false` neither library records anything. Each assertion in a loop is now a row of its own rather than folding into the first.

`transcript.md` names an assertion as it was called, as the trace's action list already did: a WebdriverIO `expect` row reads `expect.toHaveText(...)` and a Nightwatch `verify` row `verify.visible(...)`, where both read `assert.` before.
