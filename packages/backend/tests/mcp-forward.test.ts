// What `devtools-mcp` replies when the dashboard it asks fails, and when it keeps the user's pick.

import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { LiveDashboardRecord } from '@wdio/devtools-shared'

import { forwardingHandlers } from '../src/mcp/forward.js'
import { LiveDashboardSelection } from '../src/mcp/live-selection.js'

let limited: http.Server
let limitedUrl = ''
let closedUrl = ''

const record = (url: string, startedAt: number): LiveDashboardRecord => ({
  url,
  pid: process.pid,
  startedAt,
  cwd: '/project'
})

const textOf = (result: CallToolResult) =>
  result.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n')

async function listen(server: http.Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

beforeEach(async () => {
  // A dashboard that is up but over its rate limit.
  limited = http.createServer((_request, response) => {
    response
      .writeHead(429, { 'content-type': 'application/json' })
      .end(JSON.stringify({ error: 'Rate limit exceeded, retry in 1 minute' }))
  })
  limitedUrl = await listen(limited)
  // A port nothing listens on any more.
  const gone = http.createServer()
  closedUrl = await listen(gone)
  await new Promise((resolve) => gone.close(resolve))
})

afterEach(async () => {
  await new Promise((resolve) => limited.close(resolve))
})

describe('devtools-mcp when the picked dashboard fails', () => {
  it('passes an error from a dashboard that is up through, and keeps the pick', async () => {
    const selection = new LiveDashboardSelection(() => [
      record(limitedUrl, 2),
      record(closedUrl, 1)
    ])
    selection.select(Number(new URL(limitedUrl).port))
    const result = await forwardingHandlers(selection).live_status!({})
    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain('Rate limit exceeded, retry in 1 minute')
    expect(await selection.target()).toEqual({ url: limitedUrl })
  })

  it('forgets the pick when nothing answers at its address, saying why', async () => {
    const selection = new LiveDashboardSelection(() => [
      record(limitedUrl, 2),
      record(closedUrl, 1)
    ])
    selection.select(Number(new URL(closedUrl).port))
    const result = await forwardingHandlers(selection).live_status!({})
    expect(result.isError).toBe(true)
    expect(textOf(result)).toMatch(/stopped answering \(fetch failed\)/)
    expect(await selection.target()).toHaveProperty('choices')
  })
})
