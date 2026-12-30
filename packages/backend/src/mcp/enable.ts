import type { FastifyInstance } from 'fastify'
import logger from '@wdio/logger'
import { LIVE_API, liveMcpHost, liveMcpLines } from '@wdio/devtools-shared'

import { recordLiveDashboard } from './discovery.js'
import type { LiveRouteDeps } from '../live-actions.js'
import { registerLiveRoutes } from '../live-routes.js'
import { onlyLocalCallers } from '../local-caller.js'
import type { DashboardToolDeps } from './handlers.js'
import { registerMcpRoute } from './route.js'

const log = logger('@wdio/devtools-backend')

/** Serves the dashboard's tools at `/mcp` and the run at `/api/live/*`, before the server listens; returns the step to run once it listens, which records where it runs for `devtools-mcp` and returns the function that removes that record. Undefined, with a warning, on a bind off loopback. Each adapter prints how to connect, where its own users look. */
export function enableDashboardMcp(
  server: FastifyInstance,
  run: LiveRouteDeps,
  {
    host,
    port,
    workerConnected
  }: Pick<DashboardToolDeps, 'workerConnected'> & {
    host: string
    port: number
  }
): (() => () => void) | undefined {
  const reachable = liveMcpHost(host)
  if (!reachable) {
    log.warn(liveMcpLines(host, port).join(' '))
    return undefined
  }
  // No web page reads the run or drives the dashboard's tools, whether it asks directly or through DNS rebinding.
  server.addHook(
    'onRequest',
    onlyLocalCallers(host, [LIVE_API.status, LIVE_API.mcp])
  )
  registerLiveRoutes(server, run, workerConnected)
  registerMcpRoute(server, {
    activeRun: () => run.activeRun(),
    get: (uid) => run.get(uid),
    waitsForRerun: (uid) => run.waitsForRerun(uid),
    workerConnected,
    server
  })
  return () => recordLiveDashboard(port, `http://${reachable}:${port}`)
}
