#!/usr/bin/env node
// `devtools-mcp`: the dashboard's tools for an AI client that starts its MCP
// servers as commands. Its own tsup entry, like `server.ts`, so its body is
// never hoisted into a shared chunk.

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'

import { forwardingHandlers, SELECTION_TOOLS } from './mcp/forward.js'
import { createDashboardMcpServer } from './mcp/server.js'
import { DASHBOARD_TOOLS } from './mcp/tools.js'

void createDashboardMcpServer(forwardingHandlers(), [
  ...DASHBOARD_TOOLS,
  ...SELECTION_TOOLS
]).connect(new StdioServerTransport())
