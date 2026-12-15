---
'@wdio/devtools-app': patch
'@wdio/devtools-trace-query': patch
'@wdio/opentelemetry': patch
---

A trace zip another test tool wrote now reads with what a debugging agent needs, in both the layout it used before and the one it uses now:

- A failed assertion shows the message the test runner reported, with its expected and actual values, instead of a bare "Expect failed".
- An error the page threw and did not catch is listed with the console errors.
- Each action shows the source around its call, and its title names what it acted on, such as `Uncheck getByRole('checkbox').nth(1)`.
- The filmstrip shows again in the newer layout, which stores frames by path, so `traceScreenshot` returns the page at an action.
- A request that failed in transport reads as status 0 with no duration, where that writer stores -1.
- A runner step the summary names opens as the one action it stands for.

Error messages no longer carry terminal colour codes, in any trace. Images and attachments in a folder are read only when shown, as `resources/` entries already were.
