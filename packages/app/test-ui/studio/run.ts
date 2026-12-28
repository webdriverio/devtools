// The run the studio specs mount, and the keys they press.

import type { CommandLog, NetworkRequest } from '@wdio/devtools-shared'

import { commandLog } from '../support/builders.js'
import { loginRun, suiteRegistry } from '../shell/fixtures.js'

const START = 1_700_000_000_000
const SITE = 'https://the-internet.herokuapp.com'
const PIXEL =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

export const { passing, failing, suite } = loginRun
export const FINISHED = suiteRegistry({ ...suite, tests: [passing, failing] })
export const going = { ...failing, state: 'running' as const, end: undefined }

export const step = (
  id: number,
  testUid: string,
  overrides: Partial<CommandLog>
): CommandLog =>
  commandLog({
    id,
    testUid,
    startTime: START + id * 1000,
    timestamp: START + id * 1000 + 200,
    screenshot: PIXEL,
    ...overrides
  })

export const COMMANDS = [
  step(1, passing.uid, { command: 'url', args: [`${SITE}/login`] }),
  step(2, passing.uid, { command: 'getTitle', result: 'The Internet' }),
  step(3, failing.uid, { command: 'url', args: [`${SITE}/login`] }),
  step(4, failing.uid, { command: 'url', args: [`${SITE}/secure`] }),
  step(5, failing.uid, {
    command: 'click',
    args: ['#nope'],
    error: { name: 'Error', message: 'no element matched #nope' }
  })
]

export const REQUEST: NetworkRequest = {
  id: 'login',
  url: `${SITE}/authenticate`,
  method: 'POST',
  status: 500,
  type: 'fetch',
  timestamp: START + 5000,
  startTime: START + 5000,
  time: 20
}

export const keydown = (key: string) =>
  new KeyboardEvent('keydown', {
    key,
    cancelable: true,
    bubbles: true,
    composed: true
  })

export const press = (key: string) => window.dispatchEvent(keydown(key))

export async function frames(count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    await new Promise(requestAnimationFrame)
  }
}

/** The commands the rest of the dashboard is told to show. */
export function shownCommands(): { names: string[]; stop: () => void } {
  const names: string[] = []
  const listener = (event: Event) => {
    const { command } = (event as CustomEvent<CommandEventProps>).detail
    names.push(command.command)
  }
  window.addEventListener('show-command', listener)
  return {
    names,
    stop: () => window.removeEventListener('show-command', listener)
  }
}
