import { describe, expect, it } from 'vitest'

import { ensureBidiCapability } from '../src/bidi.js'

const builderWith = (own: Record<string, unknown> = {}) => {
  const caps = new Map(Object.entries(own))
  return { caps, builder: { getCapabilities: () => caps } }
}

const requested = (own?: Record<string, unknown>) => {
  const { caps, builder } = builderWith(own)
  ensureBidiCapability(builder)
  return Object.fromEntries(caps)
}

describe('ensureBidiCapability', () => {
  // Regression: a BiDi session dismissed every alert before the test could answer it.
  it('asks for BiDi and leaves alerts to the test', () => {
    expect(requested()).toEqual({
      webSocketUrl: true,
      unhandledPromptBehavior: 'ignore'
    })
  })

  it("keeps the test's own way of handling alerts", () => {
    expect(requested({ unhandledPromptBehavior: 'accept' })).toEqual({
      webSocketUrl: true,
      unhandledPromptBehavior: 'accept'
    })
  })

  it('keeps a way of handling alerts set on the browser options', () => {
    const { caps, builder } = builderWith()
    ensureBidiCapability({
      ...builder,
      getChromeOptions: () => new Map([['unhandledPromptBehavior', 'accept']])
    })
    expect(Object.fromEntries(caps)).toEqual({ webSocketUrl: true })
  })

  it('changes nothing for a session that set BiDi itself', () => {
    expect(requested({ webSocketUrl: false })).toEqual({ webSocketUrl: false })
  })
})
