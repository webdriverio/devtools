---
'@wdio/devtools-trace-query': minor
---

Compare two traces from where they first part. `traceCompare(a, b)` lines the two traces' actions up by the action key `@wdio/opentelemetry` emits as `devtools.action.key`, and returns the first action only one of them ran, or the first lined-up action whose status or error differs, with each side's action, its error with a failed assertion's expected and actual, and the console lines and requests around it, then counts what differs after it. It reads a passing run against a failing one, or two attempts of one test opened with `attempt`. Two traces too different to line up still return their first divergence, saying what follows it was not counted. The result stays within its `maxChars`, and its text is redacted like every other query's.
