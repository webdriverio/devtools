---
patch
---

With BiDi serving the session, a fetch or XHR the page makes keeps its request and response bodies. The adapter used to drop the page's own network rows once BiDi delivered, so its fetch rows had none. Each page fetch/XHR row is now matched to its BiDi row and that row is re-sent with the page's bodies, so the request is still listed once. A page row with no BiDi match is dropped, as before.
