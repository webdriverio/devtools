import { Element } from '@core/element'
import { html, css, nothing } from 'lit'
import { customElement, property, state } from 'lit/decorators.js'
import { consume } from '@lit/context'
import type { Metadata, RunPlanWsPayload } from '@wdio/devtools-shared'
import {
  metadataContext,
  runPlanContext,
  suiteContext
} from '../../controller/context.js'
import type { SuiteStatsFragment } from '../../controller/types.js'
import { showTabStatus } from '../../controller/tab-status.js'
import { RUN_CARD_STYLES, renderRunCard } from '../run-card.js'
import { rootEntries } from '../studio/story-source.js'
import { failedRuns } from './failed-runs.js'
import { isParallelOn, parallelLimit, setParallelOn } from './parallel.js'
import { runFooter, runFooterStyles } from './run-footer.js'
import { getRunAllDisabledReason } from './runnerCapabilities.js'
import { RETRIED_TITLE } from './constants.js'
import { TestState, type StatusFilter } from './types.js'
import { countRetried, runProgress, type RunStatus } from './suite-summary.js'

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
  { status: TestState.SKIPPED, label: 'skipped' },
  {
    status: 'retried',
    label: 'on retry',
    title: `${RETRIED_TITLE}. Show only these`
  }
] as const satisfies readonly {
  status: StatusFilter
  label: string
  title?: string
}[]

const BAR_STATES = ['passed', 'failed', 'running'] as const

@customElement(SUMMARY)
export class DevtoolsSidebarSummary extends Element {
  static styles = [
    ...Element.styles,
    RUN_CARD_STYLES,
    runFooterStyles,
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

  @consume({ context: metadataContext, subscribe: true })
  @property({ attribute: false })
  metadata: Metadata | undefined = undefined

  @consume({ context: runPlanContext, subscribe: true })
  @property({ attribute: false })
  plan: RunPlanWsPayload | undefined = undefined

  @state()
  private parallel = isParallelOn()

  @state()
  private activeStatus: StatusFilter | null = null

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

  #toggleStatus(status: StatusFilter): void {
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
    const { summary, status } = runProgress(this.suites, this.plan)
    showTabStatus(status, summary)
    if (summary.total === 0) {
      return nothing
    }
    const counts = {
      ...summary,
      retried: status === 'running' ? 0 : countRetried(this.suites)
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
        ({ status: state }) => counts[state] || this.activeStatus === state
      ).map((chip) => ({
        ...chip,
        label: `${counts[chip.status]} ${chip.label}`,
        pressed: this.activeStatus === chip.status,
        toggle: () => this.#toggleStatus(chip.status)
      })),
      footer: runFooter({
        running: status === 'running',
        failed: failedRuns(this.metadata, rootEntries(this.suites)).flat()
          .length,
        allRefused: getRunAllDisabledReason(this.metadata),
        limit: parallelLimit(this.metadata),
        parallel: this.parallel,
        onParallel: () => {
          this.parallel = !this.parallel
          setParallelOn(this.parallel)
        }
      })
    })
  }
}

declare global {
  interface HTMLElementTagNameMap {
    [SUMMARY]: DevtoolsSidebarSummary
  }
}
