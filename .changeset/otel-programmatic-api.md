---
'@wdio/opentelemetry': minor
---

This is the first release published from the release workflow, with npm provenance.

New `loadManifests` and `pushManifests` exports push artifacts manifests to an OpenTelemetry collector from code, without the `wdio-otel` CLI. The CLI is unchanged. `pushManifests` reads the OpenTelemetry settings from `process.env`, as the CLI does, and its result lists the `unreadable` zips; the CLI exits 1 when there are any.
