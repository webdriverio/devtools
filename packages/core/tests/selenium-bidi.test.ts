import { describe, expect, it, vi } from 'vitest'

import { pageBodyCommands, seleniumBidiSend } from '../src/selenium-bidi.js'

describe('seleniumBidiSend', () => {
  const driverWith = (send: (command: unknown) => Promise<unknown>) => ({
    getBidi: async () => ({
      send,
      subscribe: async () => {},
      socket: { on: () => {} }
    })
  })

  it('unwraps a result, and the whole reply older versions resolve', async () => {
    const wrapped = await seleniumBidiSend(
      driverWith(async () => ({ type: 'success', result: { collector: 'c1' } }))
    )
    expect(await wrapped?.('network.addDataCollector', {})).toEqual({
      collector: 'c1'
    })
    const bare = await seleniumBidiSend(
      driverWith(async () => ({ collector: 'c2' }))
    )
    expect(await bare?.('network.addDataCollector', {})).toEqual({
      collector: 'c2'
    })
  })

  it('rejects an error reply, typed or not, which selenium resolves', async () => {
    const untyped = await seleniumBidiSend(
      driverWith(async () => ({ error: 'unknown command', message: 'x' }))
    )
    await expect(untyped?.('network.getData', {})).rejects.toThrow(
      'network.getData: unknown command x'
    )
    const send = await seleniumBidiSend(
      driverWith(async () => ({
        type: 'error',
        error: 'unknown command',
        message: 'network.addDataCollector'
      }))
    )
    await expect(send?.('network.addDataCollector', {})).rejects.toThrow(
      'network.addDataCollector: unknown command'
    )
  })

  // Regression: selenium drops a command sent to a browser that has gone and waits 30s for its answer.
  it('refuses a command once the connection has closed', async () => {
    const send = vi.fn()
    const closed = await seleniumBidiSend({
      getBidi: async () => ({
        send,
        subscribe: async () => {},
        socket: { on: () => {}, readyState: 3 }
      })
    })
    await expect(closed!('network.removeIntercept', {})).rejects.toThrow(
      'network.removeIntercept: the browser session has ended'
    )
    expect(send).not.toHaveBeenCalled()
  })

  it('offers nothing for a driver without a BiDi connection', async () => {
    expect(await seleniumBidiSend({})).toBeUndefined()
    expect(
      await seleniumBidiSend({ getBidi: async () => ({}) })
    ).toBeUndefined()
  })

  it('reads the collector id and the bytes out of the replies', async () => {
    const send = vi.fn(async (method: string) =>
      method === 'network.addDataCollector'
        ? { collector: 'c1' }
        : { bytes: { type: 'string', value: 'x' } }
    )
    const cmds = pageBodyCommands(send)
    expect(
      await cmds.addDataCollector({
        dataTypes: ['response'],
        maxEncodedDataSize: 1
      })
    ).toBe('c1')
    expect(
      await cmds.getData({
        dataType: 'response',
        collector: 'c1',
        request: 'R1',
        disown: true
      })
    ).toEqual({ type: 'string', value: 'x' })
  })
})
