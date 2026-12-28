import { describe, it, expect } from 'vitest'
import type { CommandLog, TracePlayerFrame } from '@wdio/devtools-shared'

import { runStart } from '../src/utils/elapsed.js'

const command = (timestamp: number, startTime?: number): CommandLog => ({
  command: 'click',
  args: [],
  timestamp,
  startTime
})
const frame = (timestamp: number) => ({ timestamp }) as TracePlayerFrame

describe('runStart', () => {
  it('is when the first action started, not when it ended', () => {
    expect(runStart([command(900, 400), command(1200, 1000)])).toBe(400)
  })

  it('is when it ended for an action with no recorded start', () => {
    expect(runStart([command(900), command(1200)])).toBe(900)
  })

  it('is the first picture when that came earlier', () => {
    expect(runStart([command(900, 400)], [frame(250), frame(700)])).toBe(250)
  })

  it('does not depend on the order the entries arrived in', () => {
    expect(runStart([command(1200), command(400)])).toBe(400)
  })

  it('is undefined for a run with nothing in it, not the epoch', () => {
    expect(runStart()).toBeUndefined()
  })
})
