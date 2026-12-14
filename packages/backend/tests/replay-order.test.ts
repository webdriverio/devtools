import { describe, expect, it } from 'vitest'
import type { CommandLog, OrderEvent } from '@wdio/devtools-shared'

import { replayOrder } from '../src/baseline/replay-order.js'

const DOC = 1_800_000_000_000
const event = (seq: number, doc = DOC): OrderEvent => ({
  doc,
  seq,
  t: seq * 10,
  kind: 'answer',
  method: 'GET',
  url: `https://site.test/${seq}`,
  call: 0
})
const row = (
  command: string,
  startTime: number,
  pageSeq?: CommandLog['pageSeq']
): CommandLog => ({
  command,
  args: [],
  timestamp: startTime + 50,
  startTime,
  ...(pageSeq ? { pageSeq } : {})
})

describe('replayOrder', () => {
  it('is undefined for a run that recorded no page events', () => {
    expect(replayOrder({ commands: [row('click', 1)] })).toBeUndefined()
    expect(
      replayOrder({ orderEvents: [], commands: [row('click', 1)] })
    ).toBeUndefined()
  })

  it('is undefined when no command was placed among the events', () => {
    expect(
      replayOrder({ orderEvents: [event(1)], commands: [row('click', 1)] })
    ).toBeUndefined()
  })

  it('puts events in page order, documents in the order they started', () => {
    const order = replayOrder({
      orderEvents: [event(2), event(1, DOC + 5000), event(1)],
      commands: [row('click', 1, { doc: DOC, seq: 0 })]
    })
    expect(order?.events.map((e) => [e.doc, e.seq])).toEqual([
      [DOC, 1],
      [DOC, 2],
      [DOC + 5000, 1]
    ])
  })

  it('keeps the commands placed in the page order, in the order they started', () => {
    const order = replayOrder({
      orderEvents: [event(1)],
      commands: [
        row('getText', 300, { doc: DOC, seq: 1 }),
        row('url', 100),
        row('click', 200, { doc: DOC, seq: 0 })
      ]
    })
    expect(order?.commands).toEqual([
      { command: 'click', pageSeq: { doc: DOC, seq: 0 } },
      { command: 'getText', pageSeq: { doc: DOC, seq: 1 } }
    ])
  })

  it("carries where a command that waited on the page returned, so the replay's wait ends there", () => {
    const order = replayOrder({
      orderEvents: [event(1)],
      commands: [
        {
          ...row('findElement', 100, { doc: DOC, seq: 0 }),
          pageSeqEnd: { doc: DOC, seq: 1 }
        },
        row('click', 200, { doc: DOC, seq: 2 })
      ]
    })
    expect(order?.commands).toEqual([
      {
        command: 'findElement',
        pageSeq: { doc: DOC, seq: 0 },
        until: { doc: DOC, seq: 1 }
      },
      { command: 'click', pageSeq: { doc: DOC, seq: 2 } }
    ])
  })
})
