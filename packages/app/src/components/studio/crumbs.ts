import { html, nothing } from 'lit'

import '~icons/lucide/chevron-up.js'
import '~icons/lucide/chevron-down.js'
import '~icons/lucide/chevron-right.js'
import '~icons/lucide/panel-left.js'
import '~icons/lucide/panel-right.js'
import '~icons/lucide/play.js'
import '~icons/lucide/square.js'
import '~icons/lucide/git-compare-arrows.js'

import { formatDuration } from '../workbench/actionItems/duration.js'
import type { Lane } from './story.js'

export interface Crumbs {
  lane?: Lane
  lanes: readonly Lane[]
  panels: boolean
  /** On a small window: the list lies open over the page. */
  tests: boolean
  running: boolean
  onTest: (dir: -1 | 1) => void
  onTree: () => void
  onPanels: () => void
  onRun?: () => void
  onCompare?: () => void
  onStop?: () => void
}

const STATE_WORD: Partial<Record<Lane['state'], string>> = {
  passed: 'Passed',
  failed: 'Failed',
  running: 'Running',
  skipped: 'Skipped',
  pending: 'Waiting'
}

/** Opens the list on a window too small to keep it beside the page. */
export const treeButton = ({
  tests,
  onTree
}: Pick<Crumbs, 'tests' | 'onTree'>) =>
  html`<button
    class="tool open-tree"
    title="List the tests (T)"
    aria-label="List the tests"
    aria-expanded="${tests}"
    @click="${onTree}"
  >
    <icon-lucide-panel-left></icon-lucide-panel-left>
  </button>`

/** Which test is on screen and what to do with it. */
export function crumbs(of: Crumbs) {
  const { lane, lanes, panels } = of
  return html`<header class="crumbs">
    ${treeButton(of)} ${lanes.length > 1 ? stepper(of) : nothing}
    ${
      lane
        ? html`<div class="path">
              ${lane.path.map(
                (part) =>
                  html`<span class="part" title="${part}">${part}</span
                    ><icon-lucide-chevron-right></icon-lucide-chevron-right>`
              )}
              <h2 title="${lane.title}">${lane.title}</h2>
            </div>
            ${chip(lane)}`
        : html`<div class="path"></div>`
    }
    <div class="acts">
      ${doing(of)}
      <button
        class="tool open-panels"
        title="${panels ? 'Hide' : 'Show'} the panels (P)"
        aria-label="Panels"
        aria-pressed="${panels}"
        @click="${of.onPanels}"
      >
        <icon-lucide-panel-right></icon-lucide-panel-right>
      </button>
    </div>
  </header>`
}

const stepper = ({ lane, lanes, onTest }: Crumbs) => {
  const at = lane ? lanes.indexOf(lane) : -1
  return html`<div class="stepper" role="group" aria-label="Test">
    <button
      class="tool"
      title="Previous test (↑)"
      aria-label="Previous test"
      aria-disabled="${at <= 0}"
      @click="${() => onTest(-1)}"
    >
      <icon-lucide-chevron-up></icon-lucide-chevron-up>
    </button>
    <button
      class="tool"
      title="Next test (↓)"
      aria-label="Next test"
      aria-disabled="${at === lanes.length - 1}"
      @click="${() => onTest(1)}"
    >
      <icon-lucide-chevron-down></icon-lucide-chevron-down>
    </button>
  </div>`
}

const chip = ({ state, duration }: Lane) => {
  const word = STATE_WORD[state]
  return word
    ? html`<span class="chip" data-state="${state}">
        <i></i>${word}
        ${
          duration === undefined || state === 'running'
            ? nothing
            : html`<small>${formatDuration(duration)}</small>`
        }
      </span>`
    : nothing
}

/** Run again and Stop are one button, so it keeps the keyboard. */
const doing = ({ lane, running, onRun, onCompare, onStop }: Crumbs) => {
  const stops = running && onStop
  const act = stops ? onStop : onRun
  return html`${
    !stops && onRun && lane?.state === 'failed'
      ? html`<button
          class="act quiet"
          title="Keep this run and run the test again, to compare them"
          @click="${onCompare}"
        >
          <icon-lucide-git-compare-arrows></icon-lucide-git-compare-arrows
          ><span>Rerun and compare</span>
        </button>`
      : nothing
  }${
    act
      ? html`<button
          class="act"
          title="${stops ? 'Stop the run' : 'Run this test again'}"
          @click="${act}"
        >
          ${
            stops
              ? html`<icon-lucide-square></icon-lucide-square>`
              : html`<icon-lucide-play></icon-lucide-play>`
          }<span>${stops ? 'Stop' : 'Run again'}</span>
        </button>`
      : nothing
  }`
}
