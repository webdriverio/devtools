---
'@wdio/selenium-devtools': minor
---

jest's global `expect` and chai assertions now show up as rows in the Actions list and the trace, passing and failing, as `node:assert` ones already did. A matcher's row is named after the call, such as `expect.toBe`, `expect.not.toBe` or `expect.resolves.toEqual`, and a chai row as `expect.equal` or `assert.equal`. A failing row carries the library's message and the values it compared, so a test that failed on a jest or chai assertion no longer has a trace that reads as passed. An assertion on a value read from the page targets the element it came from. The libraries' own errors and console output are unchanged, and with `captureAssertions: false` neither library records anything.
