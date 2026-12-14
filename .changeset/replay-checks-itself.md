---
'@wdio/devtools-service': minor
'@wdio/selenium-devtools': minor
'@wdio/nightwatch-devtools': minor
'@wdio/devtools-backend': minor
'@wdio/devtools-app': minor
---

Replay network says whether it followed the recording. Every replayed test reports how far it followed its recording (the recorded responses it served and any call that reached the server instead, whether its requests were intercepted at all, the recorded events it released in order and any it could not, the recorded commands it never reached, and, when the run recorded its order, whether the page matched the recorded page at every step), and Compare's reading under Latest run starts with it: "Replay followed the recording: …", or "Replay left the recording: …" with the first place it did not, and then no reading of the baseline. The page checks run on every ordered replay whose recording supports them; there is no separate strict mode or option to choose.
