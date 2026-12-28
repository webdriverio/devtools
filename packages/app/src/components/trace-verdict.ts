import { Element } from '@core/element'
import { css, html, nothing } from 'lit'
import { customElement } from 'lit/decorators.js'
import { consume } from '@lit/context'
import {
  failedCommands,
  traceOutcome,
  TRACE_OUTCOME,
  type CommandLog,
  type Metadata,
  type TraceActionChild,
  type TraceOutcome
} from '@wdio/devtools-shared'

import {
  actionGroupsContext,
  commandContext,
  metadataContext
} from '../controller/context.js'
import { actionsSpan } from '../utils/trace-summary.js'
import { RUN_CARD_STYLES, renderRunCard } from './run-card.js'
import { formatDuration } from './workbench/actionItems/duration.js'

const COMPONENT = 'wdio-devtools-trace-verdict'

const VERDICT: Record<TraceOutcome, { label: string; colour: string }> = {
  passed: { label: 'Passed', colour: 'var(--vscode-charts-green)' },
  failed: { label: 'Failed', colour: 'var(--vscode-charts-red)' },
  unknown: {
    label: 'Outcome unknown',
    colour: 'var(--vscode-descriptionForeground)'
  }
}

/** What an opened trace came to, over its actions: the card a run of traces has over its list. */
@customElement(COMPONENT)
export class DevtoolsTraceVerdict extends Element {
  @consume({ context: commandContext, subscribe: true })
  commands: CommandLog[] | undefined = undefined

  @consume({ context: actionGroupsContext, subscribe: true })
  groups?: TraceActionChild[]

  @consume({ context: metadataContext, subscribe: true })
  metadata: Metadata | undefined = undefined

  static styles = [
    ...Element.styles,
    RUN_CARD_STYLES,
    css`
      :host {
        display: block;
        flex: none;
        color: var(--vscode-foreground);
      }
    `
  ]

  render() {
    const commands = this.commands ?? []
    if (!commands.length) {
      return nothing
    }
    const outcome = traceOutcome({ trace: { commands }, groups: this.groups })
    const { label, colour } = VERDICT[outcome]
    this.style.setProperty('--status', colour)
    // A step can fail with none of its actions failing, a hook's own error say.
    const failed =
      failedCommands(commands).length ||
      (outcome === TRACE_OUTCOME.FAILED ? 1 : 0)
    const { device, capabilities } = this.metadata ?? {}
    const { browserName } = (capabilities ?? {}) as { browserName?: string }
    return renderRunCard({
      label,
      count: html`<b>${commands.length}</b>
        ${commands.length === 1 ? 'action' : 'actions'}`,
      segments: [
        { status: 'passed', count: commands.length - failed },
        { status: 'failed', count: failed }
      ],
      total: commands.length,
      note: [
        failed ? `${failed} failed` : '',
        formatDuration(actionsSpan(commands)),
        device?.name ?? browserName
      ]
        .filter(Boolean)
        .join(' · ')
    })
  }
}

declare global {
  interface HTMLElementTagNameMap {
    [COMPONENT]: DevtoolsTraceVerdict
  }
}
