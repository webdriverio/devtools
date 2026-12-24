---
minor
---

Replay network answers page loads and form submits from the recording in Chrome and Edge too, redirects included, so a failure on a server-rendered page, such as a login form, can be replayed. They are answered over the browser's own DevTools address, so on a remote grid that does not pass it on they still reach the server. A call that failed in the preserved run now fails in the replay as well. A page the recording could not keep, such as a download, is let through and named in the replay's report.
