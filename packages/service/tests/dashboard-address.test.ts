import { afterEach, describe, expect, it } from 'vitest'
import { RUNNER_ENV } from '@wdio/devtools-shared'

import { dashboardAddress } from '../src/dashboard-address.js'

afterEach(() => {
  delete process.env[RUNNER_ENV.DASHBOARD_HOST]
  delete process.env[RUNNER_ENV.DASHBOARD_PORT]
})

describe('dashboardAddress', () => {
  it('reports to the dashboard the capabilities name', () => {
    process.env[RUNNER_ENV.DASHBOARD_PORT] = '4000'

    expect(dashboardAddress({ hostname: 'localhost', port: 3000 })).toEqual({
      hostname: 'localhost',
      port: 3000
    })
  })

  it("falls back to the launcher's address when a watch-mode worker's capabilities lack one", () => {
    process.env[RUNNER_ENV.DASHBOARD_HOST] = '127.0.0.1'
    process.env[RUNNER_ENV.DASHBOARD_PORT] = '4000'

    expect(dashboardAddress(undefined)).toEqual({
      hostname: '127.0.0.1',
      port: 4000
    })
    expect(dashboardAddress({ mode: 'live' })).toEqual({
      mode: 'live',
      hostname: '127.0.0.1',
      port: 4000
    })
  })

  it('reports nowhere when neither names a dashboard', () => {
    expect(dashboardAddress(undefined)).toBeUndefined()
    expect(dashboardAddress({ mode: 'live' })).toEqual({ mode: 'live' })
  })
})
