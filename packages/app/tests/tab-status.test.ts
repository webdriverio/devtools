// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { beforeEach, describe, expect, it, vi } from 'vitest'

import { emptyTally } from '../src/utils/test-outcome.js'

const logoPath = readFileSync(
  path.join(import.meta.dirname, '../src/assets/icons/logo.svg'),
  'utf8'
).match(/<path d="([^"]+)"/)![1]
const icon = () => document.querySelector<HTMLLinkElement>('link')!.href

beforeEach(() => {
  vi.resetModules()
  document.head.innerHTML = '<link rel="icon" href="http://localhost/logo.svg">'
  document.title = 'WebdriverIO Devtools'
})

describe('showTabStatus', () => {
  it('leads the title with the result and badges the logo with it, from the page each time', async () => {
    const { showTabStatus } = await import('../src/controller/tab-status.js')
    const tally = {
      ...emptyTally(),
      total: 5,
      passed: 2,
      failed: 1,
      running: 1
    }

    showTabStatus('running', tally)
    expect(document.title).toBe('3/5 running · WebdriverIO Devtools')
    const running = icon()

    showTabStatus('failed', { ...tally, failed: 2, passed: 3 })
    expect(document.title).toBe('✗ 2 failed · WebdriverIO Devtools')
    expect(icon()).toMatch(/^data:image\/svg/)
    const drawn = decodeURIComponent(icon())
    expect(drawn).toContain('#EA5906')
    expect(drawn).toContain(logoPath)
    expect(icon()).not.toBe(running)

    showTabStatus('passed', { ...tally, passed: 5 })
    expect(document.title).toBe('✓ 5 passed · WebdriverIO Devtools')

    showTabStatus('idle', emptyTally())
    expect(document.title).toBe('WebdriverIO Devtools')
    expect(icon()).toBe('http://localhost/logo.svg')
  })
})
