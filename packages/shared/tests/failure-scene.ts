import {
  failureClues,
  type CommandLog,
  type ConsoleLog,
  type FailureEvidence,
  type NetworkRequest
} from '../src/index.js'

export const APP = 'http://shop.test'

export const command = (
  name: string,
  at: number,
  extra: Partial<CommandLog> = {}
): CommandLog => ({
  command: name,
  args: [],
  startTime: at,
  timestamp: at + 10,
  ...extra
})

export const request = (
  path: string,
  at: number,
  extra: Partial<NetworkRequest> = {}
): NetworkRequest => ({
  id: `${path}@${at}`,
  url: path.startsWith('http') ? path : `${APP}${path}`,
  method: 'GET',
  type: 'fetch',
  status: 200,
  timestamp: at,
  startTime: at,
  endTime: at + 5,
  ...extra
})

export const pageError = (text: string, at: number): ConsoleLog => ({
  type: 'error',
  args: [text],
  timestamp: at,
  source: 'browser'
})

export const page = (path: string, ...lines: string[]) =>
  [`[Page: Shop — ${APP}${path}]`, ...lines.map((line) => `  ${line}`)].join(
    '\n'
  )

export const failing = (message: string, extra: Partial<CommandLog> = {}) =>
  command('click', 5000, {
    args: ['#save'],
    selector: '#save',
    error: { name: 'Error', message },
    snapshotText: page('/settings'),
    ...extra
  })

export const cluesFor = (
  failed: CommandLog,
  evidence: Partial<FailureEvidence> = {}
) =>
  failureClues(failed, {
    networkRequests: [],
    consoleLogs: [],
    ...evidence,
    commands: [...(evidence.commands ?? []), failed]
  })

export const mismatch = (expected: string, received: string) =>
  failing(`Expected: ${expected}\nReceived: ${received}`, {
    command: 'assert.equal',
    args: []
  })
