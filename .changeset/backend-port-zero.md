---
'@wdio/devtools-backend': patch
---

`start({ port: 0 })` now binds a free port the operating system picks, as `listen(0)` does. It used to treat 0 as no port and ask for 3000, so two backends started with port 0 at the same time could both try 3000 and one would fail with "address already in use". The `devtools-backend` command is unchanged: `--port 0` still falls back to its default.
