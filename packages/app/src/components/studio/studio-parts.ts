import { html, nothing } from 'lit'
import { styleMap } from 'lit/directives/style-map.js'

import '~icons/lucide/maximize-2.js'
import '~icons/lucide/minimize-2.js'

import type { CommandLog } from '@wdio/devtools-shared'

import { collectErrors } from '../workbench/errors/collect.js'
import { comparedTest, renderDockTabs } from '../workbench/dock-tabs.js'
import { BAR_PX } from './browser-stack.js'
import type { WindowStack } from './browser-windows.js'
import type { RunInputs } from './run-inputs.js'
import type { TransportAction } from './transport.js'
import { firstFailure, type Story, type StoryStep } from './story.js'

import '../browser/snapshot.js'
import '../browser/trace-timeline.js'
import '../browser/trace-player-controls.js'
import '../sidebar.js'
import './browser-stack.js'
import './transport.js'
import '../trace-verdict.js'
import '../workbench/action-path-bar.js'
import '../workbench/actions.js'

export interface Tree {
  style: string
  kind: 'tests' | 'traces' | 'actions'
  playerMode: boolean
}

/** What the run is made of, on the ground beside the sheet. */
export function tree({ style, kind, playerMode }: Tree) {
  const inside = {
    traces: () => html`<slot name="tree"></slot>`,
    tests: () => html`<wdio-devtools-sidebar></wdio-devtools-sidebar>`,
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

/** What the page keeps of the stage's height when many browsers run at once, and the most bars there are over it. */
const PAGE_LEAST = 260
const MOST_BARS = 7

export interface Stage {
  /** The page on screen, small. */
  light?: string
  waiting: boolean
  watched?: CommandLog
  follows: boolean
  stack: WindowStack
  /** The stage's own height, once it is on screen. */
  height?: number
  onBringForward: (laneUid: string) => void
}

/** The page, over its own light, and the other browsers of a parallel run behind it. */
export function stage(of: Stage) {
  const { light, waiting, watched, follows, stack, height = Infinity } = of
  const bars = Math.max(
    1,
    Math.min(MOST_BARS, Math.floor((height - PAGE_LEAST) / BAR_PX))
  )
  const behind = Math.min(bars, Math.max(0, stack.most - 1))
  return html`
    <section class="stage" aria-label="The page">
      <div
        class="light"
        style="${light ? `background-image: url(${light})` : ''}"
      ></div>
      <wdio-devtools-browser
        ?several="${Boolean(stack.front)}"
        ?follows="${follows}"
        .watched="${watched}"
        stacked="${stack.windows.length ? stack.windows[0].state : nothing}"
        style="${styleMap({ '--behind': `${behind * BAR_PX}px` })}"
      >
        <wdio-devtools-browser-stack
          slot="behind"
          .behind="${stack.windows.slice(1, bars + 1)}"
          .front="${stack.windows[0]?.key}"
          @bring-forward="${(event: CustomEvent<string>) =>
            of.onBringForward(event.detail)}"
        ></wdio-devtools-browser-stack>
      </wdio-devtools-browser>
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
}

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
  const { steps } = of.story
  // A run that starts has no steps yet: the page does not move for that moment.
  return steps.length || of.following !== undefined
    ? html`<section
        class="deck live"
        aria-label="Playback"
        style="${steps.length ? '' : 'visibility: hidden'}"
      >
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
        errors: collectErrors(run.commands, run.suites).length,
        compared: comparedTest(run.selectedTestUid, run.baselines)
      })}
      ${onWide ? widen(wide, onWide) : nothing}
    </wdio-devtools-tabs>
  </aside>`
