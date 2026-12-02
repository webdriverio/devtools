---
'@wdio/devtools-service': minor
'@wdio/selenium-devtools': minor
'@wdio/nightwatch-devtools': minor
---

The artifacts manifest format changed incompatibly. Artifact paths are relative to the manifest's directory (a path on another Windows drive stays absolute), and `tests[].specFile` is relative to the working directory when it lies under it. The manifest now carries `manifestVersion: 2`, so a reader can tell it from the older format. A script that read the absolute artifact path must resolve it against the manifest's directory.
