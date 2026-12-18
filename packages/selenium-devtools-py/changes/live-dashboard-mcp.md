---
minor
---

Let an AI use the live dashboard with `devtools_mcp = true` in `pytest.ini`, `--devtools-mcp`, `DEVTOOLS_MCP=1` or `devtools.enable(mcp=True)`. The run prints how to connect: `npx -y -p @wdio/devtools-backend devtools-mcp` in any MCP client finds the running dashboard on whatever port it took, and the dashboard also answers at `http://localhost:<port>/mcp`. The AI sees the run and each test, and can rerun, Preserve & Rerun, compare and stop.
