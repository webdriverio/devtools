---
patch
---

Make screencast videos with ffmpeg 9, which removed the `-vsync` option the
encoder passed. When the encode fails, the warning now includes ffmpeg's own
error.
