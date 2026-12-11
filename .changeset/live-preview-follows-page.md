---
'@wdio/devtools-app': patch
---

During a live run the dashboard's page preview now follows the page as it changes, instead of staying on the document the page started as. A page that builds its content in script after load, as most single-page apps do, showed an empty preview for the whole run until a row was clicked. Selecting a row or a mutation still pins the preview to that point until the next run starts; a trace opened in the player still starts at its first capture.
