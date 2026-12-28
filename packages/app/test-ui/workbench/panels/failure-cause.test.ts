import { FAILURE_CLUE, type FailureClue } from '@wdio/devtools-shared'

import {
  OPEN_DOCK_TAB_EVENT,
  REVEAL_LOG_EVENT,
  SELECT_REQUEST_EVENT
} from '@/controller/constants.js'
import '@components/workbench/errors/failure-cause.js'
import type { DevtoolsFailureCause } from '@components/workbench/errors/failure-cause.js'
import type { DevtoolsCopyButton } from '@components/copy-button.js'

import { mount, settle } from '../../support/mount.js'
import { shadow, shadowAll, text, texts } from '../../support/queries.js'

const PANEL = 'wdio-devtools-failure-cause'
const COPY = 'wdio-devtools-copy-button'

const missing: FailureClue = {
  kind: FAILURE_CLUE.MISSING_ELEMENT,
  weight: 95,
  headline: 'Nothing matched #login on /login',
  suggestions: [{ label: 'button "Log in"', selector: 'aria/Log in' }]
}
const failedRequest: FailureClue = {
  kind: FAILURE_CLUE.FAILED_REQUEST,
  weight: 80,
  headline: 'POST /api/orders answered 500',
  requestId: 'req-7'
}
const pageError: FailureClue = {
  kind: FAILURE_CLUE.PAGE_ERROR,
  weight: 60,
  headline: 'The page threw: cart is undefined',
  loggedAt: 4200
}

const mountClues = (...clues: FailureClue[]) =>
  mount<DevtoolsFailureCause>(PANEL, { clues })

/** The events the panel sent the dock while `act` ran, as [type, detail]. */
function dockEvents(act: () => void): [string, unknown][] {
  const seen: [string, unknown][] = []
  const listen = (event: Event) =>
    seen.push([event.type, (event as CustomEvent).detail])
  const types = [OPEN_DOCK_TAB_EVENT, SELECT_REQUEST_EVENT, REVEAL_LOG_EVENT]
  types.forEach((type) => window.addEventListener(type, listen))
  act()
  types.forEach((type) => window.removeEventListener(type, listen))
  return seen
}

describe('wdio-devtools-failure-cause', () => {
  it('renders nothing without a clue', async () => {
    const panel = await mountClues()

    expect(shadow(panel, 'section')).toBeNull()
  })

  it('names the strongest clue as the likely cause and lists the rest', async () => {
    const panel = await mountClues(missing, failedRequest)

    expect(text(shadow(panel, 'h3'))).toBe('Likely cause')
    expect(text(shadow(panel, '.headline'))).toBe(missing.headline)
    expect(texts(panel, '.others li > span')).toEqual([failedRequest.headline])
  })

  it('says only what differed when the evidence names no cause', async () => {
    const panel = await mountClues({
      kind: FAILURE_CLUE.VALUE_DIFFERS,
      weight: 40,
      headline: 'Expected 3, got 2'
    })

    expect(text(shadow(panel, 'h3'))).toBe('What differed')
  })

  it('does not call a request that failed beside the test a cause', async () => {
    const panel = await mountClues({ ...failedRequest, weight: 48 })

    expect(text(shadow(panel, 'h3'))).toBe('Recorded nearby')
  })

  it('offers a suggested locator on the page only when one was recorded', async () => {
    expect(texts(await mountClues(missing), '.suggestions .proof')).toEqual([])

    const tried: string[] = []
    const panel = await mount<DevtoolsFailureCause>(PANEL, {
      clues: [missing],
      tryLocator: (selector: string) => tried.push(selector)
    })
    shadow(panel, '.suggestions .proof')!.click()
    expect(tried).toEqual(['aria/Log in'])
  })

  it('opens the Network tab on the request that failed', async () => {
    const panel = await mountClues(failedRequest)

    expect(dockEvents(() => shadow(panel, '.proof')!.click())).toEqual([
      [OPEN_DOCK_TAB_EVENT, { label: 'Network' }],
      [SELECT_REQUEST_EVENT, 'req-7']
    ])
  })

  it('opens the Console tab on the line the page threw', async () => {
    const panel = await mountClues(pageError)

    expect(dockEvents(() => shadow(panel, '.proof')!.click())).toEqual([
      [OPEN_DOCK_TAB_EVENT, { label: 'Console' }],
      [REVEAL_LOG_EVENT, 4200]
    ])
  })

  it('offers no link for a clue that has no row to open', async () => {
    const panel = await mountClues(missing)

    expect(shadow(panel, '.proof')).toBeNull()
  })

  it('copies a suggested locator and says so', async () => {
    const panel = await mountClues(missing)
    const copy = shadow<DevtoolsCopyButton>(panel, COPY)!
    const written: string[] = []
    const { writeText } = navigator.clipboard
    navigator.clipboard.writeText = async (value) => {
      written.push(value)
    }
    try {
      shadow(copy, 'button')!.click()
      await new Promise((resolve) => setTimeout(resolve))
      await settle(copy)
    } finally {
      navigator.clipboard.writeText = writeText
    }

    expect(written).toEqual(['aria/Log in'])
    expect(shadow(copy, 'button')!.getAttribute('aria-label')).toBe('Copied')
    expect(shadowAll(panel, '.suggestions li')).toHaveLength(1)
  })
})
