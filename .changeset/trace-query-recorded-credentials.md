---
'@wdio/devtools-trace-query': patch
---

Mask the credentials a trace recorded in its credential headers wherever else they appear. An `Authorization` value was masked only in header maps, so the same token in an assertion's title, its values, an error message, a console line or a URL came back as recorded. Every query now also masks each `Authorization` and `Proxy-Authorization` value the trace's requests carry, whole, without its scheme and, for `Basic`, decoded, and each `Cookie` and `Set-Cookie` value, including in the start an assertion's title keeps of a long value. A `Basic` password that is not ASCII is masked as the text it encodes, not only as its bytes. A part shorter than 8 characters or made of letters alone is left to the whole-value mask, so it cannot mask ordinary words. A trace whose headers recorded more than 1000 different credentials, or more than 131072 characters of them, is refused while redaction is on rather than masked in part.

An assertion's title cuts each value to 38 characters before any redaction runs, so a value holding a typed password or a recorded credential after other text could end in its start, which no pattern matched. The start of either, 4 characters or longer, right before a title's `…` now reads as `••••`.
