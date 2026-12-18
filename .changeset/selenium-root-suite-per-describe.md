---
'@wdio/selenium-devtools': patch
---

The Selenium adapter now reports each top-level `describe` (Mocha, Jest) and each Cucumber feature as a suite of its own, under the spec or feature file it comes from. It used to keep one suite for the whole run, renamed to whichever `describe` ran last and filed under the working folder, so a file with two `describe` blocks, or a run of several files, showed every test under the last suite's name, and rerunning that suite from the dashboard reran only part of what it listed. Each suite now keeps its tests, ends when the run moves to another (and again if the run comes back to it), and has the same id in a rerun, so the dashboard updates it in place. A test inside a nested Mocha `describe` belongs to its outermost one, which is the suite a rerun of it selects. A test outside any `describe` still joins the suite in progress.
