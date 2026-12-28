// Several traces opened together: the list of them, the playing trace's
// actions under its own row, and stepping from one trace to the next.

import { TRACE_OUTCOME } from '@wdio/devtools-shared'

import '@components/trace-run-list.js'
import type { DevtoolsTraceRunList } from '@components/trace-run-list.js'
import { TRACE_RUN_SELECT_EVENT } from '@/controller/constants.js'
import type { TraceRunEntry } from '@/controller/trace-run.js'
import { commandContext } from '@/controller/context.js'

import { commandLog } from '../support/builders.js'
import { mountWithContext, settle } from '../support/mount.js'
import { shadow, shadowAll, text } from '../support/queries.js'

const ready = (
  id: number,
  name: string,
  outcome: (typeof TRACE_OUTCOME)[keyof typeof TRACE_OUTCOME]
): TraceRunEntry => ({
  id,
  path: `traces/${name}.zip`,
  label: name,
  status: 'ready',
  summary: {
    outcome,
    titlePath: ['Login', name],
    startTime: id,
    duration: 2500
  }
})

const ENTRIES: TraceRunEntry[] = [
  ready(0, 'rejects a bad password', TRACE_OUTCOME.FAILED),
  {
    id: 1,
    path: 'traces/notes.zip',
    label: 'notes',
    status: 'error',
    error: 'not a trace zip'
  },
  ready(2, 'signs in', TRACE_OUTCOME.PASSED),
  ready(3, 'signs out', TRACE_OUTCOME.PASSED)
]

async function mountList(
  selectedId?: number,
  entries = ENTRIES
): Promise<DevtoolsTraceRunList> {
  const list = await mountWithContext<DevtoolsTraceRunList>(
    'wdio-devtools-trace-run-list',
    [{ context: commandContext, value: [commandLog({ command: 'url' })] }],
    { entries, selectedId }
  )
  await settle(list)
  return list
}

/** The trace ids the list asks to play while `act` runs. */
function picks(list: DevtoolsTraceRunList, act: () => void): number[] {
  const picked: number[] = []
  const listener = (event: Event) =>
    picked.push((event as CustomEvent<number>).detail)
  list.addEventListener(TRACE_RUN_SELECT_EVENT, listener)
  act()
  list.removeEventListener(TRACE_RUN_SELECT_EVENT, listener)
  return picked
}

const stepButton = (list: DevtoolsTraceRunList, label: string) => {
  const found = shadow<HTMLButtonElement>(list, `button[aria-label="${label}"]`)
  if (!found) {
    throw new Error(`no "${label}" button rendered`)
  }
  return found
}

describe('wdio-devtools-trace-run-list', () => {
  it("lists the playing trace's actions under its own row, and no other's", async () => {
    const list = await mountList(2)

    const rows = shadowAll(list, 'li')
    const holding = rows.map((row) =>
      Boolean(row.querySelector(':scope > wdio-devtools-actions'))
    )
    expect(holding).toEqual([false, false, true, false])
  })

  // Regression: a run whose traces recorded nothing was headed "Passed".
  it('claims no result for a run whose every outcome is unknown', async () => {
    const list = await mountList(undefined, [
      ready(0, 'one', TRACE_OUTCOME.UNKNOWN),
      ready(1, 'two', TRACE_OUTCOME.UNKNOWN)
    ])
    expect(text(shadow(list, '.pill'))).toBe('Outcome unknown')
    expect(list.dataset.status).toBe('idle')
  })

  it('says which of the playable traces is playing', async () => {
    const list = await mountList(2)

    expect(
      text(shadow(list, 'nav[aria-label="Step through the traces"] span'))
    ).toBe('Trace 2 of 3')
  })

  it('steps to the next and previous playable trace, past one that would not open', async () => {
    const forward = await mountList(2)
    expect(
      picks(forward, () => stepButton(forward, 'Next trace').click())
    ).toEqual([3])

    const back = await mountList(2)
    expect(
      picks(back, () => stepButton(back, 'Previous trace').click())
    ).toEqual([0])
  })

  it('offers no step past either end', async () => {
    const first = await mountList(0)
    const disabled = (button: HTMLButtonElement) =>
      button.getAttribute('aria-disabled') === 'true'
    expect(disabled(stepButton(first, 'Previous trace'))).toBe(true)
    expect(disabled(stepButton(first, 'Next trace'))).toBe(false)
    expect(
      picks(first, () => stepButton(first, 'Previous trace').click())
    ).toEqual([])

    const last = await mountList(3)
    expect(disabled(stepButton(last, 'Next trace'))).toBe(true)
  })

  it('counts a second quick step from the trace still loading', async () => {
    const list = await mountList(0)

    expect(
      picks(list, () => {
        stepButton(list, 'Next trace').click()
        stepButton(list, 'Next trace').click()
      })
    ).toEqual([2, 3])
  })

  it('pins the playing trace row over its actions', async () => {
    const list = await mountList(0)

    const row = shadow<HTMLElement>(list, '.trace[aria-current="true"]')
    expect(row && getComputedStyle(row).position).toBe('sticky')
  })

  it('offers no stepping before a trace plays', async () => {
    const list = await mountList()

    expect(
      shadowAll(list, 'nav[aria-label="Step through the traces"]')
    ).toHaveLength(0)
    expect(shadowAll(list, 'wdio-devtools-actions')).toHaveLength(0)
  })

  it("shows each trace's suite and how long it ran, not its path", async () => {
    const list = await mountList(2)

    const [failed, unreadable] = shadowAll(list, '.trace')
    expect(text(failed.querySelector('.detail'))).toBe('Login')
    expect(text(failed.querySelector('.time'))).toBe('2.50s')
    expect(failed.getAttribute('title')).toContain('traces/rejects a bad')
    expect(text(unreadable.querySelector('.detail'))).toBe(
      'Could not open: not a trace zip'
    )
  })

  it('tells two traces of one test apart by their own part of the path', async () => {
    const attempt = (id: number, folder: string): TraceRunEntry => ({
      ...ready(id, 'signs in', TRACE_OUTCOME.FAILED),
      path: `/repo/test-results/${folder}/trace.zip`
    })
    const list = await mountList(0)
    list.entries = [attempt(0, 'signs-in'), attempt(1, 'signs-in-retry1')]
    await settle(list)

    expect(shadowAll(list, '.detail').map(text)).toEqual([
      'signs-in',
      'signs-in-retry1'
    ])
  })

  it('counts what the run came to, and lists one state when its chip is picked', async () => {
    const list = await mountList(2)

    expect(text(shadow(list, '.pill'))).toBe('Failed')
    expect(text(shadow(list, '.count'))).toBe('2/4 passed')
    expect(shadowAll(list, '.legend button').map(text)).toEqual([
      '2 passed',
      '1 failed',
      '1 unreadable'
    ])

    shadow<HTMLButtonElement>(list, '.legend .failed')?.click()
    await settle(list)
    // The trace playing stays listed, so its actions never vanish.
    expect(shadowAll(list, '.name').map(text)).toEqual([
      'rejects a bad password',
      'signs in'
    ])
  })

  it('names a trace of several tests by its first, and says how many more', async () => {
    const list = await mountList(undefined, [
      {
        ...ready(0, 'run', TRACE_OUTCOME.PASSED),
        summary: {
          outcome: TRACE_OUTCOME.PASSED,
          tops: ['Login', 'Checkout', 'Search'],
          startTime: 0,
          duration: 10
        }
      } as TraceRunEntry
    ])

    expect(text(shadow(list, '.name'))).toBe('Login')
    expect(text(shadow(list, '.detail'))).toBe('and 2 more')
  })

  it('names a trace known only by its session by when it was recorded', async () => {
    const startTime = Date.UTC(2026, 11, 23, 9, 30)
    const list = await mountList(undefined, [
      {
        id: 0,
        path: 'traces/trace-9759188d4409f64be16fea400a1bee78.zip',
        label: 'trace-9759188d4409f64be16fea400a1bee78',
        status: 'ready',
        summary: { outcome: TRACE_OUTCOME.PASSED, startTime, duration: 10 }
      }
    ])

    expect(text(shadow(list, '.name'))).toContain('2026')
    expect(text(shadow(list, '.name'))).not.toContain('9759188d')
  })
})
