import { html, nothing, type TemplateResult } from 'lit'
import { keyed } from 'lit/directives/keyed.js'

import { COMPARE_TAB } from '../../controller/constants.js'

import '~icons/lucide/code-xml.js'
import '~icons/lucide/list.js'
import '~icons/lucide/square-terminal.js'
import '~icons/lucide/arrow-down-up.js'
import '~icons/lucide/triangle-alert.js'
import '~icons/lucide/info.js'
import '~icons/lucide/person-standing.js'
import '~icons/lucide/scroll-text.js'
import '~icons/lucide/git-compare-arrows.js'

import '../tabs.js'
import './source.js'
import './logs.js'
import './console.js'
import './metadata.js'
import './network.js'
import './errors.js'
import './a11y-tree.js'
import './transcript.js'
import './compare.js'

// Made once, so a tab is not drawn again for an icon that is the same.
const ICONS = {
  source: html`<icon-lucide-code-xml></icon-lucide-code-xml>`,
  log: html`<icon-lucide-list></icon-lucide-list>`,
  console: html`<icon-lucide-square-terminal></icon-lucide-square-terminal>`,
  network: html`<icon-lucide-arrow-down-up></icon-lucide-arrow-down-up>`,
  errors: html`<icon-lucide-triangle-alert></icon-lucide-triangle-alert>`,
  metadata: html`<icon-lucide-info></icon-lucide-info>`,
  a11y: html`<icon-lucide-person-standing></icon-lucide-person-standing>`,
  transcript: html`<icon-lucide-scroll-text></icon-lucide-scroll-text>`,
  compare: html`<icon-lucide-git-compare-arrows></icon-lucide-git-compare-arrows>`
}

export interface DockTabs {
  /** A trace is shown, which has panels a live run has not. */
  player: boolean
  consoleLines?: number
  requests?: number
  errors: number
  /** The test whose preserved run can be compared. */
  compared?: string
}

/** The selected test when a run of it is preserved: Compare shows that one and no other, so another test's would open onto nothing. */
export function comparedTest(
  selected: string | undefined,
  baselines: ReadonlyMap<string, unknown> | undefined
): string | undefined {
  return selected && baselines?.has(selected) ? selected : undefined
}

/** Every panel of a run, as the tabs of a `wdio-devtools-tabs`. */
export function renderDockTabs(tabs: DockTabs): TemplateResult {
  return html`
    <wdio-devtools-tab label="Source" .icon="${ICONS.source}">
      <wdio-devtools-source></wdio-devtools-source>
    </wdio-devtools-tab>
    <wdio-devtools-tab label="Log" .icon="${ICONS.log}">
      <wdio-devtools-logs></wdio-devtools-logs>
    </wdio-devtools-tab>
    <wdio-devtools-tab
      label="Console"
      .icon="${ICONS.console}"
      .badge="${tabs.consoleLines || 0}"
    >
      <wdio-devtools-console-logs
        id="console-logs-tab"
      ></wdio-devtools-console-logs>
    </wdio-devtools-tab>
    <wdio-devtools-tab
      label="Network"
      .icon="${ICONS.network}"
      .badge="${tabs.requests || 0}"
    >
      <wdio-devtools-network></wdio-devtools-network>
    </wdio-devtools-tab>
    <wdio-devtools-tab
      label="Errors"
      .icon="${ICONS.errors}"
      badgeTone="danger"
      .badge="${tabs.errors}"
    >
      <wdio-devtools-errors></wdio-devtools-errors>
    </wdio-devtools-tab>
    <wdio-devtools-tab label="Metadata" .icon="${ICONS.metadata}">
      <wdio-devtools-metadata></wdio-devtools-metadata>
    </wdio-devtools-tab>
    ${
      tabs.player
        ? html`<wdio-devtools-tab label="A11y" .icon="${ICONS.a11y}">
              <wdio-devtools-a11y></wdio-devtools-a11y>
            </wdio-devtools-tab>
            <wdio-devtools-tab label="Transcript" .icon="${ICONS.transcript}">
              <wdio-devtools-transcript></wdio-devtools-transcript>
            </wdio-devtools-tab>`
        : nothing
    }
    ${tabs.compared ? renderCompare(tabs.compared) : nothing}
  `
}

// Keyed: another test's comparison is a new tab, which a request to open this test's (`key`) waits for.
const renderCompare = (uid: string) =>
  keyed(
    uid,
    html`<wdio-devtools-tab
      label="${COMPARE_TAB}"
      data-key="${uid}"
      .icon="${ICONS.compare}"
    >
      <wdio-devtools-compare></wdio-devtools-compare>
    </wdio-devtools-tab>`
  )
