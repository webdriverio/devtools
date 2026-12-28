---
'@wdio/devtools-service': patch
'@wdio/selenium-devtools': patch
'@wdio/nightwatch-devtools': patch
---

Make screencast videos with ffmpeg 9, which removed the `-vsync` option the encoder passed. When ffmpeg is installed but fails, the warning now gives ffmpeg's own error instead of saying the binary is missing.
