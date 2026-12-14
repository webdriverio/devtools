---
minor
---

A replay keeps the server out of the run: a `fetch` or XHR the recording does not have never reaches it. The page refuses one whose method and path the preserved run never requested, and a call beyond the ones the recording made to a URL is failed at the intercept. A request whose URL changes every run still matches the recorded call to its method and path. The run's log ends with what it blocked. Page loads, scripts, stylesheets and images still reach the server. Driver-side network rows now carry the request's destination, which tells a fetch or XHR apart from a page's own resources whether or not its body was kept. Each replayed test's report lists what it blocked, which the dashboard's Compare reading names.
