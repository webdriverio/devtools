---
'@wdio/devtools-app': minor
'@wdio/devtools-backend': minor
---

Once a failed run is preserved, the Compare tab reruns the test against that same baseline in two ways: Rerun live, against the server, and Replay network, with each `fetch` / `XMLHttpRequest` call answered from the baseline's recording, matched by method, URL and how many times the test had called it (in Firefox page loads too). Both keep the baseline, so a live rerun and a replay can be compared with the same failure, and Compare labels the latest run "live network" or "network replayed". A baseline with nothing the browser can be served (in Chrome and Edge page loads always reach the server) is not rerun, and a notice says why. Messages the dashboard could only log before, such as a failed preserve or a run the framework cannot launch, now show in that notice too.
