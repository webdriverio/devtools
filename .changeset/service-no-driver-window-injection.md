---
'@wdio/devtools-service': patch
---

The service's own injection calls, made when a session is re-armed after `reloadSession` or a context change, no longer open a driver window. Such a call used to hold the filmstrip's poll for its full bound and replace the window of the user command that ran alongside it.
