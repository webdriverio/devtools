import { afterEach, describe, expect, it, vi } from 'vitest'

import { exitCleanlyOnSignal } from '../src/exit-on-signal.js'

afterEach(() => vi.restoreAllMocks())

describe('exitCleanlyOnSignal', () => {
  // Regression: Ctrl-C on show-trace died by the signal, which pnpm reports as "Command failed".
  it.each(['SIGINT', 'SIGTERM'] as const)('ends as a success on %s', (name) => {
    const before = new Set(process.listeners(name))
    const other = name === 'SIGINT' ? 'SIGTERM' : 'SIGINT'
    const beforeOther = new Set(process.listeners(other))
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never)
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    exitCleanlyOnSignal('stopped')
    const added = process.listeners(name).filter((l) => !before.has(l))
    added.forEach((listener) => listener(name))
    added.forEach((listener) => process.removeListener(name, listener))
    process
      .listeners(other)
      .filter((l) => !beforeOther.has(l))
      .forEach((listener) => process.removeListener(other, listener))

    expect(exit).toHaveBeenCalledWith(0)
    expect(log).toHaveBeenCalledWith('stopped')
  })
})
