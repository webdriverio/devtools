import { describe, expect, it } from 'vitest'
import { traceErrors } from '../src/errors.js'
import { traceSummary } from '../src/summary.js'
import { openChromeTrace, START } from './console-network-traces.js'
import { allPages, openFixture, openWritten } from './traces.js'

function errorKinds(handle: Awaited<ReturnType<typeof openFixture>>) {
  return allPages((cursor) => traceErrors(handle, { cursor })).flatMap((page) =>
    page.items.map((error) => error.kind)
  )
}

describe('console errors', () => {
  it.each([
    ['selenium-mocha-2026-11-10-ee505b9c.zip', 4],
    ['nightwatch-bdd-2026-11-10-ee505b9c.zip', 2]
  ])(
    'counts the runner failure report in %s apart from page errors',
    async (zipName, runnerLines) => {
      const handle = await openFixture(zipName)
      const { counts } = traceSummary(handle)
      expect(counts.consoleErrors).toBe(0)
      expect(counts.testOutputErrors).toBe(runnerLines)
      expect(errorKinds(handle)).not.toContain('console')
    }
  )

  it('still counts and lists an error the page logged', async () => {
    const handle = await openChromeTrace()
    const { counts } = traceSummary(handle)
    expect(counts.consoleErrors).toBe(1)
    expect(counts.testOutputErrors).toBe(1)
    const listed = allPages((cursor) => traceErrors(handle, { cursor }))
      .flatMap((page) => page.items)
      .filter((error) => error.kind === 'console')
    expect(listed.map((error) => error.message)).toEqual([
      'TypeError: user is undefined'
    ])
  })

  it('counts a repeat only when the whole text repeats, not the part that is shown', async () => {
    const long = (end: string) => `Error: ${'x'.repeat(2000)} ${end}`
    const handle = await openWritten({
      startTime: START,
      commands: [
        { command: 'click', args: [], startTime: START, timestamp: START + 1 }
      ],
      consoleLogs: ['one', 'two', 'two'].map((end, i) => ({
        type: 'error' as const,
        args: [long(end)],
        timestamp: START + i,
        source: 'browser' as const
      }))
    })
    const { items } = traceErrors(handle)
    expect(items.map(({ times }) => times)).toEqual([undefined, 2])
  })
})
