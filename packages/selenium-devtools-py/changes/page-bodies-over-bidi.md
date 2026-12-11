---
minor
---

With WebDriver BiDi attached, a page load or form submit's network row now carries the HTML the browser was answered with. BiDi's network events never include a body, so the adapter registers a BiDi data collector when network capture attaches and reads each page's response with `network.getData`, up to 10 MiB per page. Only HTML pages served as UTF-8 are read: a redirect the browser followed, a PDF opened directly, a script, a stylesheet and an image are listed as before, and a browser without data collectors lists page loads without their HTML. A page whose HTML cannot be read, because the browser refuses the read or does not answer within 5 s, keeps its row without the HTML, and the first such page in a session logs why.
