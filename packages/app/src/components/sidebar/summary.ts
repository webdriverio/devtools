import { Element } from '@core/element'
import { html, css, nothing } from 'lit'
import { customElement, property, state } from 'lit/decorators.js'
import { consume } from '@lit/context'
import type { TestStatus } from '@wdio/devtools-shared'
import { suiteContext } from '../../controller/context.js'
import type { SuiteStatsFragment } from '../../controller/types.js'
import { showTabStatus } from '../../controller/tab-status.js'
import { RUN_CARD_STYLES, renderRunCard } from '../run-card.js'
import { TestState } from './types.js'
import {
  computeSuiteSummary,
  deriveRunStatus,
  type RunStatus
} from './suite-summary.js'

const SUMMARY = 'wdio-devtools-sidebar-summary'

const STATUS_LABEL: Record<RunStatus, string> = {
  running: 'Running',
  failed: 'Failed',
  passed: 'Passed',
  skipped: 'Skipped',
  idle: 'Idle'
}

const STATUS_CHIPS = [
  { status: TestState.PASSED, label: 'passed' },
  { status: TestState.FAILED, label: 'failed' },
  { status: TestState.RUNNING, label: 'running' },
  { status: TestState.SKIPPED, label: 'skipped' }
] as const

const BAR_STATES = ['passed', 'failed', 'running'] as const

@customElement(SUMMARY)
export class DevtoolsSidebarSummary extends Element {
  static styles = [
    ...Element.styles,
    RUN_CARD_STYLES,
    css`
      :host {
        display: block;
        font-size: 12px;
      }
    `
  ]

  @consume({ context: suiteContext, subscribe: true })
  @property({ type: Array })
  suites: Record<string, SuiteStatsFragment>[] | undefined = undefined

  @state()
  private activeStatus: TestStatus | null = null

  #statusColor(status: RunStatus): string {
    switch (status) {
      case 'failed':
        return 'var(--vscode-charts-red)'
      case 'passed':
        return 'var(--vscode-charts-green)'
      case 'skipped':
        return 'var(--vscode-charts-yellow)'
      case 'running':
        return 'var(--vscode-charts-blue)'
      default:
        return 'var(--vscode-descriptionForeground)'
    }
  }

  #toggleStatus(status: TestStatus): void {
    this.activeStatus = this.activeStatus === status ? null : status
    window.dispatchEvent(
      new CustomEvent('app-status-filter', {
        bubbles: true,
        composed: true,
        detail: { status: this.activeStatus }
      })
    )
  }

  render() {
    const summary = computeSuiteSummary(this.suites)
    const status = deriveRunStatus(summary)
    showTabStatus(status, summary)
    if (summary.total === 0) {
      return nothing
    }
    this.setAttribute('data-status', status)
    this.style.setProperty('--status', this.#statusColor(status))

    return renderRunCard({
      label: STATUS_LABEL[status],
      count: html`<b>${summary.passed}</b>/${summary.total} passed`,
      segments: BAR_STATES.map((state) => ({
        status: state,
        count: summary[state]
      })),
      total: summary.total,
      // One being filtered by stays, or nothing would take the filter off.
      chips: STATUS_CHIPS.filter(
        ({ status: state }) => summary[state] || this.activeStatus === state
      ).map((chip) => ({
        status: chip.status,
        label: `${summary[chip.status]} ${chip.label}`,
        pressed: this.activeStatus === chip.status,
        toggle: () => this.#toggleStatus(chip.status)
      }))
    })
  }
}

declare global {
  interface HTMLElementTagNameMap {
    [SUMMARY]: DevtoolsSidebarSummary
  }
}
