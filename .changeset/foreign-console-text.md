---
'@wdio/devtools-app': patch
'@wdio/devtools-trace-query': patch
---

Show the text of a console message the browser wrote itself, such as "Failed to load resource", in a trace another test tool wrote. That tool records such a message's text with no arguments, and the reader read only the arguments, so the trace player and the trace query tools listed those console errors as empty lines.
