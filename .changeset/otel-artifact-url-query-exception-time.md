---
'@wdio/opentelemetry': patch
---

- The artifact URL in `devtools.artifact.url` keeps the query and fragment of `--artifact-base-url`, so a container-wide SAS token or signature on the base reaches every link. Before, the query was dropped and the links were unsigned.
- A failed action's `exception` event is stamped at the action's end, not at push time, so it lines up with the span it belongs to.
