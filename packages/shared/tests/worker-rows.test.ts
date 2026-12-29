import { describe, expect, it } from 'vitest'

import type { CommandLog } from '../src/types.js'
import { besideWorkersOf, noteWorker, workerOf } from '../src/worker-rows.js'

const row = (command: string, timestamp: number, id: number): CommandLog => ({
  command,
  args: [],
  timestamp,
  id
})

describe('worker rows', () => {
  it('remembers who sent a list of rows, or the one row of a replace', () => {
    const rows = [row('a', 1, 0), row('b', 2, 1)]
    const command = row('c', 3, 2)
    noteWorker(rows, 4)
    noteWorker({ oldTimestamp: 3, command }, 5)
    expect([...rows, command].map(workerOf)).toEqual([4, 4, 5])
  })

  it('ignores data that is no row, and a message of no known worker', () => {
    const unknown = row('a', 1, 0)
    noteWorker([unknown], undefined)
    noteWorker(['text', null], 1)
    noteWorker('text', 1)
    expect(workerOf(unknown)).toBeUndefined()
  })

  it('keeps the rows of the same worker and those of no known one', () => {
    const [mine, theirs, unknown] = [{}, {}, {}]
    noteWorker([mine], 1)
    noteWorker([theirs], 2)
    const all = [mine, theirs, unknown]
    expect(all.filter(besideWorkersOf([mine]))).toEqual([mine, unknown])
    expect(all.filter(besideWorkersOf([unknown]))).toEqual(all)
    expect(all.filter(besideWorkersOf([]))).toEqual(all)
  })
})
