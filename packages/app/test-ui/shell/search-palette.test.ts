import type { CommandLog, NetworkRequest } from '@wdio/devtools-shared'

import {
  OPEN_DOCK_TAB_EVENT,
  SELECT_REQUEST_EVENT
} from '@/controller/constants.js'
import { commandContext, networkRequestContext } from '@/controller/context.js'
import '@components/search/search-palette.js'
import type { DevtoolsSearch } from '@components/search/search-palette.js'

import { mountWithContext, settle } from '../support/mount.js'
import { commandLog } from '../support/builders.js'
import { shadow, shadowAll, text, texts } from '../support/queries.js'

const SEARCH = 'wdio-devtools-search'
const OPTION = '[role="option"]'
const SELECTED = '[aria-selected="true"]'

const commands: CommandLog[] = [
  commandLog({ title: 'Page.navigate("/login")', callId: 'c1', timestamp: 1 }),
  commandLog({ title: 'Element.click("#login")', callId: 'c2', timestamp: 2 })
]
const requests: NetworkRequest[] = [
  {
    id: 'r1',
    url: 'http://app.test/api/login',
    method: 'POST',
    type: 'fetch',
    status: 401,
    timestamp: 2,
    startTime: 2
  }
]

async function openSearch(
  props: Partial<DevtoolsSearch> = {},
  sent = requests
): Promise<DevtoolsSearch> {
  const search = await mountWithContext<DevtoolsSearch>(
    SEARCH,
    [
      { context: commandContext, value: commands },
      { context: networkRequestContext, value: sent }
    ],
    props as Record<string, unknown>
  )
  search.toggle()
  await settle(search)
  return search
}

async function type(search: DevtoolsSearch, value: string) {
  search.input.value = value
  search.input.dispatchEvent(new InputEvent('input'))
  await settle(search)
}

async function press(search: DevtoolsSearch, key: string) {
  search.input.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, composed: true })
  )
  await settle(search)
}

function recorded(names: string[], act: () => void): [string, unknown][] {
  const seen: [string, unknown][] = []
  const listen = (event: Event) =>
    seen.push([event.type, (event as CustomEvent).detail])
  names.forEach((name) => window.addEventListener(name, listen))
  act()
  names.forEach((name) => window.removeEventListener(name, listen))
  return seen
}

describe('wdio-devtools-search', () => {
  it('opens with the box focused, and closes on the second toggle', async () => {
    const search = await openSearch()
    expect(search.dialog.open).toBe(true)
    expect(search.shadowRoot!.activeElement).toBe(search.input)

    search.toggle()
    expect(search.dialog.open).toBe(false)
  })

  it('lists what matches and marks the typed text', async () => {
    const search = await openSearch()
    await type(search, '#login')

    expect(texts(search, '.label')).toEqual(['click #login'])
    expect(text(shadow(search, 'mark'))).toBe('#login')
  })

  it('moves with the arrows, wraps, and names the option it is on', async () => {
    const search = await openSearch()
    await type(search, 'login')
    const count = shadowAll(search, OPTION).length
    await press(search, 'ArrowUp')

    expect(shadow(search, SELECTED)!.id).toBe(`option-${count - 1}`)
    expect(search.input.getAttribute('aria-activedescendant')).toBe(
      `option-${count - 1}`
    )
  })

  it('lists the matches past the first eight with its last row, by keyboard too', async () => {
    const same = Array.from({ length: 10 }, (_, i) => ({
      ...requests[0],
      id: `same-${i}`
    }))
    const search = await openSearch({}, same)
    await type(search, 'api/login')
    expect(shadowAll(search, '.label').length).toBe(8)

    await press(search, 'ArrowUp')
    expect(text(shadow(search, SELECTED))).toBe('Show more (2 hidden)')
    await press(search, 'Enter')
    expect(search.dialog.open).toBe(true)
    expect(shadowAll(search, '.label').length).toBe(10)
    expect(shadow(search, SELECTED)!.id).toBe('option-8')

    await type(search, 'api')
    expect(shadowAll(search, '.label').length).toBe(8)
  })

  it('shows the action picked with Enter', async () => {
    const search = await openSearch()
    await type(search, 'click')
    const seen = recorded(['show-command'], () =>
      search.input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
      )
    )

    expect(seen).toEqual([['show-command', { command: commands[1] }]])
    expect(search.dialog.open).toBe(false)
  })

  it('opens a request in the Network tab', async () => {
    const search = await openSearch()
    await type(search, '401')
    const seen = recorded([OPEN_DOCK_TAB_EVENT, SELECT_REQUEST_EVENT], () =>
      shadow(search, OPTION)!.click()
    )

    expect(seen).toEqual([
      [OPEN_DOCK_TAB_EVENT, { label: 'Network' }],
      [SELECT_REQUEST_EVENT, 'r1']
    ])
  })

  it('says when nothing matches', async () => {
    const search = await openSearch()
    await type(search, 'zzz')

    expect(text(shadow(search, '.none'))).toBe('Nothing in this run matches')
  })

  it('says that only the open trace was read when several are listed', async () => {
    const search = await openSearch()
    search.traces = [1, 2].map((id) => ({
      id,
      path: `trace-${id}.zip`,
      label: `trace ${id}`,
      status: 'pending' as const
    }))
    await type(search, 'zzz')

    expect(text(shadow(search, '.none'))).toBe(
      'Nothing in the open trace matches, nor any trace’s name'
    )
  })

  it("keeps the page's own shortcuts out of the box", async () => {
    const search = await openSearch()
    let reached = false
    const listen = () => (reached = true)
    window.addEventListener('keydown', listen)
    await press(search, '?')
    window.removeEventListener('keydown', listen)

    expect(reached).toBe(false)
  })
})
