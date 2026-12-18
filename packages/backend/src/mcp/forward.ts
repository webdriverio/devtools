/**
 * Handlers that answer each dashboard tool by asking a running dashboard,
 * found through the record it leaves, so an AI client configured once with
 * `devtools-mcp` reaches whichever run is up, on whatever port. With several
 * running, the user picks one (`live_select`) before any answers.
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { LIVE_API } from '@wdio/devtools-shared'
import { asTraceData } from '@wdio/devtools-trace-query'
import { z } from 'zod'

import type { ToolHandler } from './handlers.js'
import { LiveDashboardSelection } from './live-selection.js'
import { DASHBOARD_TOOLS, type DashboardToolDefinition } from './tools.js'

/** The tools only `devtools-mcp` has: it alone sees every running dashboard. */
export const SELECTION_TOOLS: readonly DashboardToolDefinition[] = [
  {
    name: 'live_dashboards',
    description:
      'Every DevTools dashboard running with mcp: true: its port, framework, project folder, start time, counts and first tests, and which one the other tools answer from. Use it when the user asks which runs are up or wants to switch.',
    inputSchema: {},
    readOnly: true
  },
  {
    name: 'live_select',
    description:
      'Answer every later call from the dashboard on this port, until called again: after the user picks one of several running dashboards, or asks to switch to another.',
    inputSchema: {
      port: z.number().int().describe('Port from live_dashboards')
    },
    readOnly: true
  }
]

const TRACE_ID = /"trace":"(t-[0-9a-f]+)"/

// fetch's own failure: nothing answered at the address, unlike an HTTP or MCP error from a dashboard that is up.
function unreachable(error: unknown): boolean {
  const cause = (error as { cause?: { code?: string } }).cause
  return (
    cause?.code === 'ECONNREFUSED' ||
    (error instanceof TypeError && error.message === 'fetch failed')
  )
}

async function ask(
  url: string,
  name: string,
  args: Record<string, unknown>
): Promise<CallToolResult> {
  const client = new Client({ name: 'devtools-mcp', version: '1.0.0' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${url}${LIVE_API.mcp}`))
  )
  try {
    return (await client.callTool({ name, arguments: args })) as CallToolResult
  } finally {
    await client.close()
  }
}

const textOf = (result: CallToolResult): string =>
  result.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n')

const text = (value: string, isError = false): CallToolResult => ({
  ...(isError ? { isError } : {}),
  content: [{ type: 'text', text: value }]
})

/** Asks the dashboard a call belongs to: the one whose live_open gave its trace id, else the selection's. */
async function forward(
  selection: LiveDashboardSelection,
  owners: Map<string, string>,
  name: string,
  args: Record<string, unknown>
): Promise<CallToolResult> {
  const owner = owners.get(String(args.trace))
  const target = owner ? { url: owner } : await selection.target()
  if ('reply' in target) {
    return target.choices
      ? text(`${target.reply}\n${asTraceData(target.choices)}`)
      : text(target.reply, true)
  }
  let result: CallToolResult
  try {
    result = await ask(target.url, name, args)
  } catch (error) {
    const message = (error as Error).message
    if (!unreachable(error)) {
      return text(
        `The dashboard at ${target.url} could not answer ${name}: ${message}`,
        true
      )
    }
    selection.forget(target.url)
    return text(
      `The dashboard at ${target.url} stopped answering (${message}). Call live_dashboards to see the ones running.`,
      true
    )
  }
  const opened = name === 'live_open' && !result.isError
  const id = opened ? TRACE_ID.exec(textOf(result))?.[1] : undefined
  if (id) {
    owners.set(id, target.url)
  }
  return 'note' in target && target.note
    ? {
        ...result,
        content: [{ type: 'text', text: target.note }, ...result.content]
      }
    : result
}

/** Every tool's handler, each forwarding to the dashboard the user picked, or the only one running. */
export function forwardingHandlers(
  selection: LiveDashboardSelection = new LiveDashboardSelection()
): Record<string, ToolHandler> {
  // A trace id is known only to the dashboard whose live_open gave it.
  const owners = new Map<string, string>()
  return {
    ...Object.fromEntries(
      DASHBOARD_TOOLS.map((tool) => [
        tool.name,
        (args: Record<string, unknown>) =>
          forward(selection, owners, tool.name, args)
      ])
    ),
    live_dashboards: async () => text(asTraceData(await selection.choices())),
    live_select: async (args) => {
      const dashboard = selection.select(Number(args.port))
      return text(
        `Every later call is answered from the dashboard on port ${Number(args.port)}, started in ${dashboard.cwd}.`
      )
    }
  }
}
