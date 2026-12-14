---
'@wdio/devtools-service': minor
'@wdio/selenium-devtools': minor
'@wdio/nightwatch-devtools': minor
'@wdio/devtools-backend': minor
'@wdio/devtools-script': minor
'@wdio/devtools-app': minor
---

A replay keeps the server out of the run: a `fetch` or `XMLHttpRequest` the recording does not have never reaches it. The page refuses one whose method and path the preserved run never requested before it leaves, as a network error does, and a call beyond the ones the recording made to a URL is failed at the intercept. A request whose URL changes every run, such as a cache-busting or session query, still matches: when its exact URL misses, it takes the next recorded call to the same method and path. The backend serves every recorded request with the responses, and each replayed rerun's log ends with what it blocked. Page loads, scripts, stylesheets and images still reach the server. Driver-side network rows now carry the request's destination, which tells a `fetch` or `XMLHttpRequest` apart from a page's own resources whether or not its body was kept. Each replayed test's report lists what it blocked (`ReplayReport.blocked`), and Compare reads a replay that blocked requests as still following its recording, adding how many it blocked and the first.
