import { RUNNER_ENV } from '@wdio/devtools-shared'

import type { ServiceOptions } from './types.js'

/**
 * The dashboard a worker reports to: the one its capabilities name, else the one its launcher stamped into the
 * environment. A watch-mode run forks a new worker that attaches to the last run's session, and WebdriverIO hands
 * that worker capabilities without `wdio:devtoolsOptions`.
 */
export function dashboardAddress(
  fromCapabilities: ServiceOptions | undefined
): ServiceOptions | undefined {
  const port = Number(process.env[RUNNER_ENV.DASHBOARD_PORT])
  if (fromCapabilities?.port || !port) {
    return fromCapabilities
  }
  return {
    ...fromCapabilities,
    hostname: process.env[RUNNER_ENV.DASHBOARD_HOST] || 'localhost',
    port
  }
}
