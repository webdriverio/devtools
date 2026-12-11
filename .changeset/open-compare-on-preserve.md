---
'@wdio/devtools-app': patch
---

Preserve & Rerun now opens the Compare tab for the test it preserved. The button selects that test, which Compare shows the baseline of, and the workbench switches to Compare as soon as the preserved run arrives, unless another tab is picked first. It waits for that test's own comparison even while another test's is still shown, and opens the bottom panel when it was collapsed. Before, the button left the selection and the open tab as they were, so Compare stayed out of view, or did not show at all when another test was selected.
