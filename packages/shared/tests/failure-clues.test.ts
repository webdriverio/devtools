import { describe, expect, it } from 'vitest'
import { failedCommands } from '../src/index.js'
import { command, failing } from './failure-scene.js'

describe('failedCommands', () => {
  it('lists failed rows in time order without the polls inside a wait', () => {
    const late = failing('late')
    const early = failing('early', { startTime: 1, timestamp: 2, id: 7 })
    const poll = failing('poll', { startTime: 1, timestamp: 2, parentId: 7 })
    expect(failedCommands([late, poll, early, command('url', 0)])).toEqual([
      early,
      late
    ])
  })
})
