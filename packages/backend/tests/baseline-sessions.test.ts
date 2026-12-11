import { beforeEach, describe, expect, it } from 'vitest'

import { baselineStore } from '../src/baselineStore.js'

const TEST_UID = 'spec::logs in'

function suites(start: number, end: number, state: 'passed' | 'failed') {
  return [
    {
      spec: {
        uid: 'spec',
        title: 'spec',
        start,
        end,
        tests: [{ uid: TEST_UID, title: 'logs in', start, end, state }],
        suites: []
      }
    }
  ]
}

function command(name: string, timestamp: number) {
  return { command: name, args: [], timestamp, testUid: TEST_UID }
}

function metadata(
  sessionId: string,
  browserName: string,
  instanceName?: string
) {
  return {
    sessionId,
    capabilities: { browserName },
    ...(instanceName ? { instanceName } : {})
  }
}

/** One test run by two multiremote instances, each tagging its frames with its own session. */
function recordTwoInstances(start = 100) {
  baselineStore.recordEvent('suites', suites(start, start + 100, 'failed'))
  baselineStore.recordEvent('metadata', metadata('a', 'chrome', 'alpha'), 'a')
  baselineStore.recordEvent('metadata', metadata('b', 'firefox', 'beta'), 'b')
  baselineStore.recordEvent('commands', [command('clickA', start + 10)], 'a')
  baselineStore.recordEvent('commands', [command('clickB', start + 20)], 'b')
  baselineStore.recordEvent(
    'consoleLogs',
    [{ type: 'log', args: ['from b'], timestamp: start + 30 }],
    'b'
  )
  baselineStore.recordEvent(
    'networkRequests',
    [{ id: 'req-a', url: 'https://a/', method: 'GET', timestamp: start + 40 }],
    'a'
  )
}

describe('baselineStore per session', () => {
  beforeEach(() => {
    baselineStore.resetActiveRun()
    baselineStore.clearAll()
  })

  it("keeps each session's frames apart, so a snapshot of one instance holds only its rows", () => {
    recordTwoInstances()

    const b = baselineStore.snapshot(TEST_UID, 'test', 'b')!
    expect(b.commands.map((c) => c.command)).toEqual(['clickB'])
    expect(b.consoleLogs).toHaveLength(1)
    expect(b.networkRequests).toEqual([])
    expect(b.sessionId).toBe('b')
    expect(b.browserName).toBe('firefox')

    const a = baselineStore.snapshot(TEST_UID, 'test', 'a')!
    expect(a.commands.map((c) => c.command)).toEqual(['clickA'])
    expect(a.networkRequests.map((r) => r.id)).toEqual(['req-a'])
    expect(a.browserName).toBe('chrome')
  })

  it("preserves only the named instance's run", () => {
    recordTwoInstances()

    const attempt = baselineStore.preserve(TEST_UID, 'test', 'a')!

    expect(attempt.commands.map((c) => c.command)).toEqual(['clickA'])
    expect(attempt.sessionId).toBe('a')
    expect(baselineStore.get(TEST_UID)?.sessionId).toBe('a')
  })

  it("keeps each session's metadata rather than the last one sent", () => {
    recordTwoInstances()

    expect(baselineStore.activeRun('a').metadata?.sessionId).toBe('a')
    expect(baselineStore.activeRun('b').metadata?.sessionId).toBe('b')
    expect(baselineStore.activeRun().metadata).toBeUndefined()
  })

  it('reads untagged frames as before: no session on the snapshot, the browser from their metadata', () => {
    baselineStore.recordEvent('metadata', metadata('s', 'chrome'))
    baselineStore.recordEvent('suites', suites(100, 200, 'failed'))
    baselineStore.recordEvent('commands', [command('click', 150)])
    baselineStore.recordEvent('commands', [command('tagged', 160)], 'other')

    const snap = baselineStore.snapshot(TEST_UID, 'test')!

    expect(snap.commands.map((c) => c.command)).toEqual(['click'])
    expect(snap).not.toHaveProperty('sessionId')
    expect(snap.browserName).toBe('chrome')
    expect(baselineStore.activeRun().commands.map((c) => c.command)).toEqual([
      'click'
    ])
  })

  it("drops a retried test's previous attempt in every session", () => {
    recordTwoInstances(100)
    baselineStore.recordEvent('suites', suites(500, 600, 'passed'))

    expect(baselineStore.activeRun('a').commands).toEqual([])
    expect(baselineStore.activeRun('b').commands).toEqual([])
  })

  it('pairs a baseline with the latest session of its instance, which a rerun reports under a new id', () => {
    recordTwoInstances(100)
    baselineStore.preserve(TEST_UID, 'test', 'a')
    baselineStore.recordEvent('suites', suites(500, 600, 'passed'))
    baselineStore.recordEvent(
      'metadata',
      metadata('a2', 'chrome', 'alpha'),
      'a2'
    )
    baselineStore.recordEvent('commands', [command('rerunA', 510)], 'a2')
    baselineStore.recordEvent(
      'metadata',
      metadata('b2', 'firefox', 'beta'),
      'b2'
    )
    baselineStore.recordEvent('commands', [command('rerunB', 520)], 'b2')

    const { baseline, latest } = baselineStore.getPair(TEST_UID)

    expect(baseline?.commands.map((c) => c.command)).toEqual(['clickA'])
    expect(latest?.commands.map((c) => c.command)).toEqual(['rerunA'])
    expect(latest?.sessionId).toBe('a2')
  })
})
