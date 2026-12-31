---
minor
---

Node.js 26.15.1 or later is required on the PATH when it is a Node 26 release, where 26.12.1 was enough before. Node 26 releases up to 26.15.0 have a critical `JSON.parse` vulnerability ([CVE-2026-143945](https://nodejs.org/en/blog/vulnerability/december-2026-json-parse-vulnerability)), and the backend now requires the fixed release. Node 22 and 24 are not affected and keep their floors. With Node 26.12.1 to 26.15.0, `enable()` now logs a warning that names the version it found and the versions it needs, returns `None`, and the run continues without capture; `selenium-devtools install-backend` prints that error and exits with code 1 when it installs. Update Node on the PATH, or attach to a backend someone else runs via `DEVTOOLS_PORT`, which needs no local Node.
