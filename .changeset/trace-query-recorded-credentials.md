---
'@wdio/devtools-trace-query': patch
---

Mask the credentials a trace recorded in its credential headers wherever else they appear. An `Authorization` value was masked only in header maps, so the same token in an assertion's title, its values, an error message, a console line or a URL came back as recorded. Every query now also masks each `Authorization` and `Proxy-Authorization` value the trace's requests carry, whole, without its scheme and, for `Basic`, decoded, and each `Cookie` and `Set-Cookie` value, including in the start an assertion's title keeps of a long value. A part shorter than 8 characters or made of letters alone is left to the whole-value mask, so it cannot mask ordinary words.
