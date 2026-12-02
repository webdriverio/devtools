---
'@wdio/devtools-app': minor
---

The Preserve & Rerun Compare tab lists network differences below the commands: each request whose order, status, response body or presence differs between the preserved run and its rerun. A request's order is the command it finished before, so a response that arrived before a click in one run and after it in the other is marked `order`, and clicking its position opens that command. Requests are matched across runs by method, path and call count. When BiDi and the page both list a fetch or XHR, the page's row (the one with the response body) is the one compared.
