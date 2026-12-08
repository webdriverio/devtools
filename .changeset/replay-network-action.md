---
'@wdio/devtools-app': minor
'@wdio/devtools-backend': minor
---

Preserve & Rerun now reruns a failed test with the network it recorded: each `fetch` / `XMLHttpRequest` call is answered from the preserved run's recording, matched by method, URL and how many times the test had called it (in Firefox page loads too), so the failure can be reproduced as it happened. The Compare tab then reruns the test against that same baseline as often as needed, with Replay network or Rerun live (against the server), and highlights the one the latest run came from, so a replay and a live rerun can be compared with the same failure. Preserve & Rerun on that test then reruns the same way: after Rerun live, it reruns live. When the baseline recorded nothing the browser can be served (in Chrome and Edge page loads always reach the server), Preserve & Rerun reruns live instead and Replay network does not rerun, each with a notice saying why. Messages the dashboard could only log before, such as a failed preserve or a run the framework cannot launch, now show in that notice too.
