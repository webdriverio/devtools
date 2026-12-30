---
minor
---

Run all in parallel. With the dashboard's Parallel switch on, "Run all" shares the test classes, and each module's other tests, over up to 3 pytest processes, with no need for pytest-xdist; a run that uses it gets that number of workers. Turn the switch off for suites that depend on each other.
