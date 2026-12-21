---
'@wdio/devtools-backend': minor
'@wdio/devtools-service': minor
'@wdio/selenium-devtools': minor
'@wdio/nightwatch-devtools': minor
---

Let an AI use the live dashboard with `mcp: true` in the devtools options. In live mode the dashboard then answers MCP: an AI client sees the run so far and each test's actions, errors, console, network, page and source, and can Rerun, Run All, Preserve & Rerun with network replay, Compare and Stop, as the dashboard's buttons do. Add it to the AI client once with `npx -y -p @wdio/devtools-backend devtools-mcp` (`claude mcp add wdio-devtools -- npx -y -p @wdio/devtools-backend devtools-mcp` in Claude Code), which finds the running dashboard on whatever port it took through a record the dashboard keeps under `~/.wdio-devtools/live`; a client configured by URL uses `http://localhost:<port>/mcp`. The run prints both. With several dashboards running, no tool answers from any until you pick one: the AI lists each with its port, framework, project folder, start time and first tests, and `live_select` answers from the one you chose until you ask to switch. The AI never connects as a dashboard, so it neither starts nor ends the run, and a page in the browser cannot call the tools.
