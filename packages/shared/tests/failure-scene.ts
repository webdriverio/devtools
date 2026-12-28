import { type CommandLog } from '../src/index.js'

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
