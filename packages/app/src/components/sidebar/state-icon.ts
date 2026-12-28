import { css, html, type TemplateResult } from 'lit'

import '~icons/mdi/check-circle.js'
import '~icons/mdi/close-circle.js'
import '~icons/mdi/alert-circle-outline.js'
import '~icons/lucide/circle-dashed.js'
import '~icons/lucide/circle-slash.js'
import '~icons/lucide/loader-circle.js'

/** What a row's status icon can say; `unreadable` is a trace the player could not open. */
export type StateIconKind =
  'running' | 'passed' | 'failed' | 'skipped' | 'idle' | 'unreadable'

/** For any host that renders a `running` icon. */
export const STATE_ICON_STYLES = css`
  .run-turn {
    width: 14px;
    height: 14px;
    animation: run-turn 0.9s linear infinite;
  }
  @keyframes run-turn {
    to {
      transform: rotate(360deg);
    }
  }
`

/** Each told by its shape before its colour. */
const ICONS: Record<StateIconKind, TemplateResult> = {
  running: html`<icon-lucide-loader-circle
    class="run-turn text-chartsBlue"
  ></icon-lucide-loader-circle>`,
  passed: html`<icon-mdi-check-circle
    class="text-chartsGreen"
  ></icon-mdi-check-circle>`,
  failed: html`<icon-mdi-close-circle
    class="text-chartsRed"
  ></icon-mdi-close-circle>`,
  skipped: html`<icon-lucide-circle-slash
    class="text-chartsYellow"
  ></icon-lucide-circle-slash>`,
  idle: html`<icon-lucide-circle-dashed
    class="text-disabledForeground"
  ></icon-lucide-circle-dashed>`,
  unreadable: html`<icon-mdi-alert-circle-outline
    class="text-chartsRed"
  ></icon-mdi-alert-circle-outline>`
}

const SPOKEN: Record<StateIconKind, string> = {
  running: 'Running',
  passed: 'Passed',
  failed: 'Failed',
  skipped: 'Skipped',
  idle: 'Not run yet',
  unreadable: 'Could not be opened'
}

/** Centred on the row's first line, so it lines up with the row's buttons. */
export function stateIcon(kind: StateIconKind): TemplateResult {
  return html`<span
    role="img"
    aria-label="${SPOKEN[kind]}"
    class="w-4 h-[18px] shrink-0 self-center grid place-items-center"
    >${ICONS[kind]}</span
  >`
}
