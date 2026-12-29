---
'@wdio/devtools-backend': patch
---

After `live_rerun`, `live_status` reports the test as pending until its new attempt starts, instead of the result the rerun is about to replace, and `live_open` and `live_compare` say that the test is being rerun instead of answering from the old attempt. An AI no longer takes the old failure for the rerun's, or compares the preserved run with itself. A rerun that ends without running the test gives its last result back.
