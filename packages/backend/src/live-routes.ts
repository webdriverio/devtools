import type { FastifyInstance } from 'fastify'
import { LIVE_API } from '@wdio/devtools-shared'

import type { LiveRouteDeps } from './live-actions.js'
import { liveRunStatus } from './live-run.js'

// Its own budget, so devtools-mcp listing the running dashboards never spends the dashboard's.
const LIVE_RATE_LIMIT = {
  config: { rateLimit: { max: 600, timeWindow: '1 minute' } }
}

/** `LIVE_API.status`: the run so far, which `devtools-mcp` shows when the user picks between running dashboards. */
export function registerLiveRoutes(
  s: FastifyInstance,
  deps: LiveRouteDeps,
  workerConnected: () => boolean
): void {
  s.get(LIVE_API.status, LIVE_RATE_LIMIT, async (_request, reply) =>
    reply.send(
      liveRunStatus(
        deps.activeRun(),
        (uid) => deps.get(uid) !== undefined,
        workerConnected(),
        (uid) => deps.waitsForRerun(uid)
      )
    )
  )
}
