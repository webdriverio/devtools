import { html, nothing, type TemplateResult } from 'lit'

import '~icons/lucide/maximize-2.js'
import '~icons/lucide/minimize-2.js'
import '~icons/lucide/rotate-ccw.js'

import type { CommandLog } from '@wdio/devtools-shared'

import { collectErrors } from '../workbench/errors/collect.js'
import { comparedTest, renderDockTabs } from '../workbench/dock-tabs.js'
import type { RunInputs } from './run-inputs.js'
import type { TransportAction } from './transport.js'
import { firstFailure, type Story, type StoryStep } from './story.js'

import '../browser/snapshot.js'
import '../browser/trace-timeline.js'
import '../browser/trace-player-controls.js'
import '../sidebar.js'
import './transport.js'
import '../trace-verdict.js'
import '../workbench/action-path-bar.js'
import '../workbench/actions.js'

export interface Tree {
  style: string
  kind: 'tests' | 'traces' | 'actions'
  playerMode: boolean
  /** Under the list of tests. */
  summary: TemplateResult | typeof nothing
}

/** What the run is made of, on the ground beside the sheet. */
export function tree({ style, kind, playerMode, summary }: Tree) {
  const inside = {
    traces: () => html`<slot name="tree"></slot>`,
    tests: () =>
      html`<wdio-devtools-sidebar></wdio-devtools-sidebar>${summary}`,
    actions: () => html`
      ${
        playerMode
          ? html`<wdio-devtools-trace-verdict></wdio-devtools-trace-verdict>`
          : nothing
      }
      <h2 class="list-name">Actions</h2>
      <div class="actions">
        <wdio-devtools-actions></wdio-devtools-actions>
      </div>
    `
  }
  return html`<nav
    class="tree"
    tabindex="-1"
    aria-label="The run"
    style="${style}"
  >
    ${inside[kind]()}
  </nav>`
}

/** Once a run is over: everything that failed in it, again, with one press. One failed test has its own button. */
export const failedAgain = (failed: number, run: () => void) =>
  failed > 1
    ? html`<div class="again">
        <button @click="${run}">
          <icon-lucide-rotate-ccw></icon-lucide-rotate-ccw>Run the ${failed}
          failed again
        </button>
      </div>`
    : nothing

/** The page, over its own light. */
export const stage = (
  light: string | undefined,
  waiting: boolean,
  watched: CommandLog | undefined
) => html`
  <section class="stage" aria-label="The page">
    <div
      class="light"
      style="${light ? `background-image: url(${light})` : ''}"
    ></div>
    <wdio-devtools-browser .watched="${watched}"></wdio-devtools-browser>
    ${
      waiting
        ? html`<div class="waiting">
            <p><span>Waiting for the run to start</span></p>
            <p class="slow">
              Still starting. The first session on a phone can take a minute.
            </p>
          </div>`
        : nothing
    }
  </section>
`

export interface Deck {
  playerMode: boolean
  story: Story
  pictureOf: (step: StoryStep) => string | undefined
  active?: number
  playing: boolean
  speed: number
  following?: boolean
  onSeek: (index: number) => void
  onDo: (event: CustomEvent<TransportAction>) => void
}

/** Playback under the page: a trace by its clock, a live run step by step. */
export function deck(of: Deck) {
  if (of.playerMode) {
    return html`<section class="deck" aria-label="Playback">
      <wdio-devtools-trace-player-controls>
        <wdio-devtools-action-path></wdio-devtools-action-path>
      </wdio-devtools-trace-player-controls>
      <wdio-devtools-trace-timeline></wdio-devtools-trace-timeline>
    </section>`
  }
  return of.story.steps.length
    ? html`<section class="deck live" aria-label="Playback">
        <wdio-devtools-transport
          .story="${of.story}"
          .pictureOf="${of.pictureOf}"
          .active="${of.active}"
          .playing="${of.playing}"
          .speed="${of.speed}"
          .failing="${Boolean(firstFailure(of.story))}"
          .following="${of.following}"
          @transport-seek="${(event: CustomEvent<number>) => of.onSeek(event.detail)}"
          @transport-do="${of.onDo}"
        ></wdio-devtools-transport>
      </section>`
    : nothing
}

const widen = (wide: boolean, onWide: () => void) =>
  html`<button
    slot="actions"
    class="tool widen"
    title="${wide ? 'Give the page its room back' : 'Widen the panels'}"
    aria-label="Wide panels"
    aria-pressed="${wide}"
    @click="${onWide}"
  >
    ${
      wide
        ? html`<icon-lucide-minimize-2></icon-lucide-minimize-2>`
        : html`<icon-lucide-maximize-2></icon-lucide-maximize-2>`
    }
  </button>`

/** Every panel, its names in a rail at the window's edge. */
export const inspector = (
  run: RunInputs & { playerMode: boolean },
  {
    open,
    wide,
    style,
    onTab,
    onWide
  }: {
    open: boolean
    wide: boolean
    style: string
    onTab: (label: string) => void
    /** Absent while the panel on show is a wide one by itself. */
    onWide?: () => void
  }
) =>
  html`<aside
    class="inspector"
    aria-label="Panels"
    style="${style}"
    ?hidden="${!open}"
  >
    <wdio-devtools-tabs
      rail
      cacheId="activeWorkbenchTab"
      ?linked=${run.playerMode}
      @tab-open="${(event: CustomEvent<string>) => onTab(event.detail)}"
    >
      ${renderDockTabs({
        player: run.playerMode,
        consoleLines: run.logs?.length,
        requests: run.requests?.length,
        errors: collectErrors(run.commands, run.suites, run.groups).length,
        compared: comparedTest(run.selectedTestUid, run.baselines)
      })}
      ${onWide ? widen(wide, onWide) : nothing}
    </wdio-devtools-tabs>
  </aside>`
