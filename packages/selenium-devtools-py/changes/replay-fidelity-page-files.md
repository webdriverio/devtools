---
patch
---

A replay no longer counts a page's fonts, recorded responses with no content, or a call the recorded run never got an answer to as calls that reached the server. Chrome reports a font a stylesheet loads with an empty request destination, so the adapter now records it as a font; a recorded call that was never answered stays open during a replay, as it did when recorded, until the run ends, when it is failed. A fetch or XHR row takes its status when its response starts, so a stream still open at a test's end is not taken for a call that was never answered.
