/**
 * The dashboard's tools over MCP at `LIVE_API.mcp`, for an AI client given the
 * dashboard's URL. Stateless: each request gets its own server over the same
 * handlers, so nothing is held per client.
 */

import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { LIVE_API } from '@wdio/devtools-shared'

import { dashboardToolHandlers, type DashboardToolDeps } from './handlers.js'
import { localCallerRefusal } from '../local-caller.js'
import { createDashboardMcpServer } from './server.js'

async function answer(
  request: FastifyRequest,
  reply: FastifyReply,
  deps: DashboardToolDeps
): Promise<void> {
  const server = createDashboardMcpServer(dashboardToolHandlers(deps))
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true
  })
  reply.hijack()
  reply.raw.on('close', () => {
    void transport.close()
    void server.close()
  })
  try {
    await server.connect(transport)
    await transport.handleRequest(request.raw, reply.raw, request.body)
  } catch (error) {
    if (!reply.raw.headersSent) {
      reply.raw.writeHead(500, { 'content-type': 'application/json' })
    }
    reply.raw.end(JSON.stringify({ error: (error as Error).message }))
  }
}

export function registerMcpRoute(
  s: FastifyInstance,
  deps: DashboardToolDeps,
  port: number
): void {
  // Stateless: no stream to open (GET) or session to end (DELETE), only requests (POST).
  s.route({
    method: ['GET', 'DELETE'],
    url: LIVE_API.mcp,
    handler: async (_request, reply) =>
      reply.code(405).header('allow', 'POST').send({ error: 'Use POST' })
  })
  s.route({
    method: 'POST',
    url: LIVE_API.mcp,
    // An AI client calls in bursts; its own budget keeps it off the dashboard's.
    config: { rateLimit: { max: 600, timeWindow: '1 minute' } },
    handler: async (request, reply) => {
      const refused = localCallerRefusal(request, port)
      if (refused) {
        return reply.code(403).send({ error: refused })
      }
      await answer(request, reply, deps)
    }
  })
}
