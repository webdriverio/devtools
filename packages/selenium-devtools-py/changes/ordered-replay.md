---
minor
---

Record the order of page events and replay network in it. With `record_order=True` (`--devtools-record-order`, ini `devtools_record_order`, or `DEVTOOLS_RECORD_ORDER=1`), the collector numbers each `fetch` or XHR answer, timer, animation frame and input event its page sees, and every test command not polled inside a `WebDriverWait` is placed in that order by one page call before it runs. A replayed rerun of a preserved test that recorded its order holds each request the recording answered at the BiDi intercept and, before each command, releases what the recorded page saw before that command, one event at a time, waiting for the page to settle after each; a poll inside a wait releases what the page saw while the waited-on command ran. The page's clock and `Math.random` are pinned to the recording, and what the replay cannot follow is skipped and logged. Page loads are not held.
