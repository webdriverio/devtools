// The run card's button runs the failed tests again, several suites at once.

import { DEFAULT_PARALLEL, TESTS_API } from '@wdio/devtools-shared'

import type { DevtoolsStudio } from '@components/studio/studio.js'
import {
  RUN_PARALLEL_KEY,
  SEVERAL_STARTED_EVENT
} from '@/controller/constants.js'

import { suiteRegistry } from '../shell/fixtures.js'
import { settle } from '../support/mount.js'
import { shadow, shadowAll, text } from '../support/queries.js'
import { COMMANDS, failing, passing, suite } from './run.js'
import { mountStudio, registryOf } from './fixtures.js'

const other = { ...failing, uid: 'other', title: 'also fails' }
const elsewhere = { ...failing, uid: 'elsewhere', title: 'fails in the cart' }
const TWO_SUITES = suiteRegistry(
  { ...suite, tests: [passing, failing, other] },
  { ...suite, uid: 'cart', title: 'Cart', tests: [elsewhere] }
)

const nativeFetch = globalThis.fetch
let sent: { path: string; body: Record<string, unknown> }[]

const card = (studio: DevtoolsStudio) =>
  shadow<HTMLElement>(
    shadow<HTMLElement>(
      shadow<HTMLElement>(studio, 'wdio-devtools-sidebar')!,
      'wdio-devtools-sidebar-summary'
    )!,
    '.card'
  )!
const go = (studio: DevtoolsStudio) =>
  card(studio).querySelector<HTMLButtonElement>('.go')!
const toggle = (studio: DevtoolsStudio) =>
  card(studio).querySelector<HTMLButtonElement>('.parallel')
const uidsOf = (groups: unknown) =>
  (groups as { uid: string }[][]).map((group) => group.map(({ uid }) => uid))

describe("the run card's button", () => {
  beforeEach(() => {
    localStorage.removeItem(RUN_PARALLEL_KEY)
    sent = []
    globalThis.fetch = (input, init) => {
      sent.push({
        path: String(input),
        body: JSON.parse(String(init?.body ?? '{}'))
      })
      return Promise.resolve(new Response('{"ok":true}'))
    }
  })

  afterEach(() => {
    globalThis.fetch = nativeFetch
    localStorage.removeItem(RUN_PARALLEL_KEY)
  })

  it('runs every failed test at once, by suite', async () => {
    const studio = await mountStudio(COMMANDS, TWO_SUITES)
    expect(text(go(studio))).toBe('Run 3 failed')
    go(studio).click()

    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({
      path: TESTS_API.run,
      body: { parallel: DEFAULT_PARALLEL, preserveBaseline: false }
    })
    expect(uidsOf(sent[0].body.groups)).toEqual([
      [failing.uid, other.uid],
      [elsewhere.uid]
    ])
  })

  it('runs them one after the other with the switch off, and remembers it', async () => {
    const studio = await mountStudio(COMMANDS, TWO_SUITES)
    expect(toggle(studio)?.getAttribute('aria-checked')).toBe('true')
    toggle(studio)?.click()
    await settle(studio)
    expect(toggle(studio)?.getAttribute('aria-checked')).toBe('false')
    expect(localStorage.getItem(RUN_PARALLEL_KEY)).toBe('false')

    go(studio).click()
    expect(sent[0].body.parallel).toBe(1)
  })

  it('runs one failed test as its own row would', async () => {
    const studio = await mountStudio()
    expect(text(go(studio))).toBe('Run 1 failed')
    go(studio).click()
    expect(sent[0].body).toMatchObject({ uid: failing.uid, runAll: false })
    expect(sent[0].body.groups).toBeUndefined()
  })

  it('stops the run while it goes on, with the switch locked', async () => {
    const running = {
      ...failing,
      state: 'running' as const,
      end: undefined,
      error: undefined
    }
    const studio = await mountStudio(
      COMMANDS,
      registryOf([passing, running], 'running')
    )
    expect(text(go(studio))).toBe('Stop')
    expect(toggle(studio)?.disabled).toBe(true)
    go(studio).click()
    expect(sent.map(({ path }) => path)).toEqual([TESTS_API.stop])
  })

  it('runs everything once nothing failed', async () => {
    const studio = await mountStudio(COMMANDS, registryOf([passing]))
    expect(text(go(studio))).toBe('Run all')
    go(studio).click()
    expect(sent[0].body).toMatchObject({ runAll: true })
  })

  it('has no switch where only one suite runs at a time', async () => {
    const studio = await mountStudio(COMMANDS, TWO_SUITES)
    studio.metadata = {
      ...studio.metadata!,
      options: { ...(studio.metadata!.options as object), parallel: 1 }
    }
    const summary = shadowAll<HTMLElement & { metadata: unknown }>(
      shadow<HTMLElement>(studio, 'wdio-devtools-sidebar')!,
      'wdio-devtools-sidebar-summary'
    )[0]
    summary.metadata = studio.metadata
    await settle(studio)
    expect(toggle(studio)).toBeFalsy()
  })

  it('is followed from its start, whoever started it', async () => {
    const studio = await mountStudio(COMMANDS, TWO_SUITES)
    const following = () =>
      (studio as unknown as { following: boolean }).following
    shadow<HTMLElement>(studio, '.stepper button')?.click()
    await settle(studio)
    expect(following()).toBe(false)
    window.dispatchEvent(new CustomEvent(SEVERAL_STARTED_EVENT))
    expect(following()).toBe(true)
  })
})
