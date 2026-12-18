import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { TRACE_DATA_NOTE } from '@wdio/devtools-trace-query'

import type { ToolHandler } from './handlers.js'
import { DASHBOARD_TOOLS, type DashboardToolDefinition } from './tools.js'

export const DASHBOARD_MCP_NAME = 'wdio-devtools'

/** The tools' own version, which an MCP client only displays. */
const DASHBOARD_MCP_VERSION = '1.0.0'

const INSTRUCTIONS = [
  'Tools for the run on the WebdriverIO DevTools dashboard, live: what passed and failed so far, each test as a trace (actions, errors, console, network, page, source), and reruns with Preserve & Rerun and Compare.',
  'Start with live_status, then live_open on a failed uid and trace_errors / trace_action on that trace.',
  TRACE_DATA_NOTE
].join('\n')

function failure(error: unknown, tool: string): CallToolResult {
  const message = error instanceof Error ? error.message : String(error)
  return {
    isError: true,
    content: [{ type: 'text', text: `${tool}: ${message}` }]
  }
}

/** An MCP server offering these tools (every dashboard tool unless told), each answered by the handler of its name. */
export function createDashboardMcpServer(
  handlers: Record<string, ToolHandler>,
  tools: readonly DashboardToolDefinition[] = DASHBOARD_TOOLS
): McpServer {
  const server = new McpServer(
    { name: DASHBOARD_MCP_NAME, version: DASHBOARD_MCP_VERSION },
    { instructions: INSTRUCTIONS, capabilities: { tools: {} } }
  )
  for (const tool of tools) {
    const handle = handlers[tool.name]!
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: {
          readOnlyHint: tool.readOnly,
          ...(tool.readOnly ? {} : { openWorldHint: true })
        }
      },
      async (args: Record<string, unknown>) => {
        try {
          return await handle(args)
        } catch (error) {
          return failure(error, tool.name)
        }
      }
    )
  }
  return server
}
