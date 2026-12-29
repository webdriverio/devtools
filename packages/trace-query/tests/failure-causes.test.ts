// Why a failed action failed, as an agent or a CI summary reads it: from the zip's own bodies, redacted, and within budget.

import { REDACTED_SECRET } from '@wdio/devtools-shared'
import { describe, expect, it } from 'vitest'
import { traceErrors } from '../src/errors.js'
import {
  traceActionWithCauses,
  traceFailureCauses
} from '../src/failure-causes.js'
import type { TraceHandle } from '../src/types.js'
import { openWritten } from './traces.js'

const START = 1_700_000_000_000
const APP = 'http://127.0.0.1:4567'
const PASSWORD = 'hunter2-Correct'

type Run = Parameters<typeof openWritten>[0]

const request = (
  path: string,
  at: number,
  extra: Partial<NonNullable<Run['networkRequests']>[number]> = {}
) => ({
  id: path,
  url: `${APP}${path}`,
  method: 'GET',
  type: 'fetch' as const,
  status: 200,
  timestamp: START + at,
  startTime: START + at,
  endTime: START + at + 5,
  responseHeaders: { 'content-type': 'application/json' },
  ...extra
})

const passing = {
  id: 1,
  command: 'url',
  args: [`${APP}/orders`],
  startTime: START,
  timestamp: START + 50
}
const failing = {
  id: 2,
  command: 'click',
  args: ['#pay'],
  selector: '#pay',
  startTime: START + 1000,
  timestamp: START + 2000,
  error: {
    name: 'Error',
    message:
      'Can\'t call click on element with selector "#pay" because element wasn\'t found'
  }
}

const open = (run: Partial<Run> = {}): Promise<TraceHandle> =>
  openWritten({ commands: [passing, failing], ...run } as Run)

const failedId = (handle: TraceHandle) =>
  traceErrors(handle).items.find((error) => error.kind === 'action')!.callId!

describe('traceFailureCauses', () => {
  it('reads the bodies the zip keeps, and names the request', async () => {
    const handle = await open({
      networkRequests: [
        request('/api/orders', 100, {
          status: 500,
          responseBody: '{"error":"orders_db_unavailable"}'
        })
      ]
    })
    const [first] = await traceFailureCauses(handle, failedId(handle))

    expect(first).toMatchObject({
      kind: 'failed-request',
      likely: true,
      text: 'GET /api/orders answered 500',
      detail: '{"error":"orders_db_unavailable"}'
    })
    expect(first!.requestId).toBeDefined()
  })

  it('lists a lookup and the click chained to it as one failure', async () => {
    const error = { name: 'Error', message: 'no such element: #pay' }
    const handle = await open({
      commands: [
        passing,
        { ...failing, id: 2, command: 'findElement', error },
        { ...failing, id: 3, startTime: START + 1001, error }
      ]
    })
    expect(traceErrors(handle).items).toEqual([
      expect.objectContaining({
        kind: 'action',
        title: expect.stringContaining('click')
      })
    ])
  })

  it('has nothing to say of an action that passed', async () => {
    const handle = await open({
      networkRequests: [request('/api/orders', 100, { status: 500 })]
    })
    const passed = 'call@1'
    const detail = await traceActionWithCauses(handle, passed)

    expect(await traceFailureCauses(handle, passed)).toEqual([])
    expect(detail).not.toHaveProperty('causes')
  })

  it('masks a typed password before it cuts what it quotes', async () => {
    // Long enough that a cut would fall inside the password.
    const said = `${'x'.repeat(150)}${PASSWORD}`
    const handle = await open({
      mutations: [
        {
          type: 'childList',
          addedNodes: [
            {
              type: 'html',
              props: {
                children: [
                  { type: 'input', props: { type: 'password', id: 'key' } }
                ]
              }
            }
          ],
          removedNodes: [],
          timestamp: START + 10
        }
      ],
      commands: [
        passing,
        {
          id: 3,
          command: 'setValue',
          args: ['#key', PASSWORD],
          selector: '#key',
          startTime: START + 60,
          timestamp: START + 90
        },
        failing
      ],
      networkRequests: [
        request('/api/login', 100, { status: 401, responseBody: said })
      ]
    } as Partial<Run>)
    const text = JSON.stringify(
      await traceFailureCauses(handle, failedId(handle))
    )

    expect(text).toContain('/api/login')
    expect(text).not.toContain(PASSWORD.slice(0, 6))
    expect(text).toContain(REDACTED_SECRET.slice(0, 1))
  })

  it('leaves the weakest out until the list fits', async () => {
    const handle = await open({
      networkRequests: [request('/api/orders', 100, { status: 500 })]
    })
    const all = await traceFailureCauses(handle, failedId(handle))
    const few = await traceFailureCauses(handle, failedId(handle), {
      maxChars: JSON.stringify(all).length - 1
    })

    expect(all.length).toBeGreaterThan(1)
    expect(few).toEqual(all.slice(0, -1))
  })
})

describe('traceActionWithCauses', () => {
  it.each([1000, 1500, 4000])('fits %i characters', async (maxChars) => {
    const handle = await open({
      networkRequests: [request('/api/orders', 100, { status: 500 })],
      commands: [
        passing,
        { ...failing, args: ['#pay', 'y'.repeat(9000)] }
      ] as Run['commands']
    })
    const detail = await traceActionWithCauses(handle, failedId(handle), {
      maxChars
    })

    expect(JSON.stringify(detail).length).toBeLessThanOrEqual(maxChars)
    expect(Boolean(detail.causes?.length)).toBe(maxChars > 1000)
  })
})
