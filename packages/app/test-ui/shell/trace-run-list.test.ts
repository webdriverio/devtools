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
  summary: { outcome, titlePath: [name], startTime: id }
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

async function mountList(selectedId?: number): Promise<DevtoolsTraceRunList> {
  const list = await mountWithContext<DevtoolsTraceRunList>(
    'wdio-devtools-trace-run-list',
    [{ context: commandContext, value: [commandLog({ command: 'url' })] }],
    { entries: ENTRIES, selectedId }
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

    const row = shadow<HTMLElement>(list, '.row[aria-current="true"]')
    expect(row && getComputedStyle(row).position).toBe('sticky')
  })

  it('offers no stepping before a trace plays', async () => {
    const list = await mountList()

    expect(
      shadowAll(list, 'nav[aria-label="Step through the traces"]')
    ).toHaveLength(0)
    expect(shadowAll(list, 'wdio-devtools-actions')).toHaveLength(0)
  })
})
