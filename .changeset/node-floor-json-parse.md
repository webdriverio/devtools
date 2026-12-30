---
'@wdio/devtools-backend': minor
'@wdio/devtools-service': minor
'@wdio/selenium-devtools': minor
'@wdio/nightwatch-devtools': minor
'@wdio/opentelemetry': minor
'@wdio/devtools-trace-query': minor
---

Require Node.js 26.15.1 or later on the 26 line, where 26.12.1 was enough before. Node 26 releases up to 26.15.0 have a critical `JSON.parse` vulnerability ([CVE-2026-143945](https://nodejs.org/en/blog/vulnerability/december-2026-json-parse-vulnerability)), and the backend parses incoming WebSocket and HTTP messages with it. Node 22 and 24 are not affected, so their floors (22.23.4, 24.22.1) stay. `engines` only warns, except with Yarn 1 or `npm --engine-strict`.
