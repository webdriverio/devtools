---
'@wdio/devtools-service': minor
'@wdio/selenium-devtools': minor
'@wdio/nightwatch-devtools': minor
---

With WebDriver BiDi attached, a page load or form submit's row in the Network tab and the trace now carries the HTML the browser was answered with. BiDi's network events never include a body, so each adapter registers a BiDi data collector when it attaches (and again after `reloadSession` in WebdriverIO) and reads each page's response from the browser with `network.getData`, up to 10 MiB per page. Only HTML pages served as UTF-8 are read: a redirect the browser followed, a PDF opened directly, a script, a stylesheet and an image are listed as before. A browser without data collectors (WebdriverIO before 10, or a driver that does not offer them) lists page loads without their HTML, as before. A page whose HTML cannot be read, because the browser refuses the read or does not answer within 5 s, keeps its row without the HTML, and the first such page in a session logs why.
