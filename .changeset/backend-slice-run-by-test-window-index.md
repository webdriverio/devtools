---
'@wdio/devtools-backend': patch
---

Slice an accumulated run into per-test slices in one pass instead of rescanning every event stream for every test. The timestamped streams are bucketed through a sorted window index (with a cursor fast path for monotonic traces), and commands are grouped by `testUid` up front. The output is identical, including item order within a slice and overlapping or boundary-touching windows, but slicing a run with many tests and large event streams no longer grows quadratically.
