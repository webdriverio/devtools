import type { CommandLog } from './types.js'

export const startOf = (command: CommandLog) =>
  command.startTime ?? command.timestamp
