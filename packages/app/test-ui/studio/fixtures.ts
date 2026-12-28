// The studio the specs mount, and how they look at it.

import {
  commandContext,
  metadataContext,
  networkRequestContext,
  suiteContext
} from '@/controller/context.js'
import type { TestStatsFragment } from '@/controller/types.js'
import '@components/studio/studio.js'
import type { DevtoolsStudio } from '@components/studio/studio.js'

import { suiteRegistry } from '../shell/fixtures.js'
import { mochaMetadata } from '../sidebar/fixtures.js'
import { COMMANDS, FINISHED, REQUEST, suite } from './run.js'
import { mountWithContext, settle } from '../support/mount.js'
import { shadow, shadowAll, text } from '../support/queries.js'

/** Mocha's root hooks, declared as in `support/mount.ts`. */
declare const beforeEach: (setup: () => void) => void
declare const afterEach: (teardown: () => void) => void

const roomy = document.createElement('style')
roomy.textContent =
  'body > div:has(wdio-devtools-studio), body > div:empty { display: flex; width: 1200px; height: 700px }'

beforeEach(() => document.head.append(roomy))
afterEach(() => roomy.remove())

export async function mountStudio(
  commands = COMMANDS,
  suites = FINISHED,
  props: Partial<DevtoolsStudio> = {}
) {
  const studio = await mountWithContext<DevtoolsStudio>(
    'wdio-devtools-studio',
    [
      { context: commandContext, value: commands },
      { context: metadataContext, value: mochaMetadata },
      { context: suiteContext, value: suites },
      { context: networkRequestContext, value: [REQUEST] }
    ],
    { hasTests: true, ...props }
  )
  await settle(studio)
  return studio
}

export const registryOf = (tests: TestStatsFragment[], state?: 'running') =>
  suiteRegistry({
    ...suite,
    ...(state ? { state, end: undefined } : {}),
    tests
  })

/** The test the bar over the page names, and how it went. */
export const named = (studio: DevtoolsStudio) =>
  text(shadow(studio, '.crumbs h2'))
export const chip = (studio: DevtoolsStudio) =>
  shadow(studio, '.crumbs .chip')?.getAttribute('data-state')

/** The step the playback under the page is on. */
export const current = (studio: DevtoolsStudio) => {
  const deck = shadow<HTMLElement>(studio, 'wdio-devtools-transport')
  return deck ? text(shadow(deck, '.now .action')) : ''
}

export const act = (studio: DevtoolsStudio, label: string) =>
  shadowAll<HTMLButtonElement>(studio, '.act, .again button').find(
    (button) => text(button) === label
  )
