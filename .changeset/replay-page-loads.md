---
'@wdio/devtools-service': minor
'@wdio/selenium-devtools': minor
'@wdio/nightwatch-devtools': minor
'@wdio/devtools-backend': minor
'@wdio/devtools-app': minor
---

Replay network answers page loads and form submits from the recording in Chrome and Edge too, redirects included, so a failure on a server-rendered page, such as a login form, can be replayed. Before, such a run was refused with a notice that it recorded nothing this browser can replay. They are answered over the browser's own DevTools address, so on a remote grid that does not pass it on they still reach the server. A call that failed in the preserved run now fails in the replay as well, a recorded page is served in the encoding its text is kept in, and in Firefox a page load that was redirected reaches the server instead of leaving the page loading. A page the recording could not keep, such as a download, is let through and named in the replay's report, a cookie set twice in one response is replayed as two, and when a replay fails otherwise than its baseline did, Compare names the responses whose cookies the recording masked. Compare no longer marks two element results as different because the browser gave the element another id.
