---
patch
---

A replayed test's report now includes the requests its page refused after the test's last command: the report is taken after the test's last drain, so such a request is listed under that test instead of the next one, or under none for a suite's last test.
