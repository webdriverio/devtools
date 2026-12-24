// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { MessageBatch } from '../src/controller/message-batch.js'

function batch() {
  const handled: number[] = []
  return { handled, messages: new MessageBatch<number>((n) => handled.push(n)) }
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('MessageBatch', () => {
  it('handles the first message at once and the rest together a frame later, in order', () => {
    const { handled, messages } = batch()
    ;[1, 2, 3].forEach((n) => messages.push(n))
    expect(handled).toEqual([1])

    vi.advanceTimersByTime(16)
    expect(handled).toEqual([1, 2, 3])
  })

  it('goes back to handling at once after a quiet frame', () => {
    const { handled, messages } = batch()
    messages.push(1)
    vi.advanceTimersByTime(16)
    messages.push(2)
    expect(handled).toEqual([1, 2])
  })

  it('handles every message as it arrives while the page is hidden, waiting ones first', () => {
    const { handled, messages } = batch()
    messages.push(1)
    messages.push(2)
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    messages.push(3)
    expect(handled).toEqual([1, 2, 3])
  })

  it('drops what waits once cleared', () => {
    const { handled, messages } = batch()
    messages.push(1)
    messages.push(2)
    messages.clear()
    vi.advanceTimersByTime(100)
    expect(handled).toEqual([1])
  })
})
