---
'@wdio/devtools-service': patch
'@wdio/selenium-devtools': patch
'@wdio/nightwatch-devtools': patch
'@wdio/devtools-backend': patch
---

A replay no longer reads "Replay left the recording: N calls to recorded URLs reached the server" for a page's own fonts, recorded responses that have no content, or a call the recorded run never got an answer to.

- Chrome reports a font a stylesheet loads with an empty request destination, as it does for a `fetch` or XHR, so fonts were recorded as calls and held. Such a request is now recorded as a font, and left to the server with the page's other files.
- A `fetch` or XHR's recorded response with no content (status 204, 205 or 304, or `content-length: 0`) is served from the recording with an empty body, where it went to the server because no body was kept.
- A call the recorded run never got an answer to (no response headers), such as a long poll still open when the test ended, now stays open during a replay, as it did then, and is counted neither as served nor as reaching the server. It is failed when the run ends, so none is still open in a session kept for the next rerun.
- A `fetch` or XHR row takes its status when its response starts, as Selenium's already did, so a stream still open when a test ends shows its status and a replay does not take it for a call that was never answered.
