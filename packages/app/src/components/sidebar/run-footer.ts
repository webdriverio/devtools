import { css, html, nothing, type TemplateResult } from 'lit'

import { RUN_CARD_EVENT } from '../../controller/constants.js'

import '~icons/lucide/play.js'
import '~icons/lucide/rotate-ccw.js'
import '~icons/lucide/square.js'

/** What the run card's button asks of the test tree. */
export type RunCardAction = 'failed' | 'all' | 'stop'

export interface RunFooter {
  running: boolean
  failed: number
  /** Why everything cannot run; the button then stays off. */
  allRefused?: string
  /** How many suites may run at once: with one there is no switch. */
  limit: number
  parallel: boolean
  onParallel: () => void
}

export const runFooterStyles = css`
  .foot {
    display: grid;
    gap: 7px;
    margin-top: 13px;
    padding-top: 13px;
    border-top: 1px solid var(--hairline);
  }
  .foot button {
    display: flex;
    align-items: center;
    width: 100%;
    border-radius: 8px;
    font-size: 12.5px;
    cursor: pointer;
  }
  .foot .go {
    justify-content: center;
    gap: 8px;
    height: 32px;
    font-weight: 500;
    color: var(--vscode-foreground);
    background: var(--raised);
    box-shadow: inset 0 0 0 1px var(--hairline);
    transition:
      background-color 0.15s,
      transform 0.15s var(--ease-out);
  }
  .foot .go:hover:enabled {
    background: var(--pressed);
  }
  .foot .go:active:enabled {
    transform: scale(0.98);
  }
  .foot .go:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .foot .go > * {
    width: 13px;
    height: 13px;
  }
  .foot icon-lucide-rotate-ccw {
    color: var(--vscode-charts-red);
  }
  .foot icon-lucide-play {
    color: var(--vscode-charts-green);
  }
  .foot .parallel {
    justify-content: space-between;
    height: 26px;
    padding: 0 2px;
    color: var(--vscode-descriptionForeground);
  }
  .foot .parallel:hover:enabled {
    color: var(--vscode-foreground);
  }
  .foot .parallel:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .foot .parallel i {
    width: 26px;
    height: 15px;
    padding: 2px;
    border-radius: 8px;
    box-sizing: border-box;
    background: color-mix(
      in srgb,
      var(--vscode-descriptionForeground) 45%,
      transparent
    );
    transition: background-color 0.2s;
  }
  .foot .parallel i::after {
    content: '';
    display: block;
    width: 11px;
    height: 11px;
    border-radius: 6px;
    background: var(--vscode-editor-background);
    transition: transform 0.2s var(--ease-out);
  }
  .foot .parallel[aria-checked='true'] i {
    background: var(--accent);
  }
  .foot .parallel[aria-checked='true'] i::after {
    transform: translateX(11px);
  }
`

const ask = (action: RunCardAction) => () =>
  window.dispatchEvent(new CustomEvent(RUN_CARD_EVENT, { detail: action }))

/** One button for all three, so it keeps the keyboard. */
export const runFooter = ({
  running,
  failed,
  allRefused,
  limit,
  parallel,
  onParallel
}: RunFooter): TemplateResult => {
  const action = running ? 'stop' : failed ? 'failed' : 'all'
  const refused = action === 'all' ? allRefused : undefined
  return html`<div class="foot">
    <button
      class="go"
      ?disabled="${refused !== undefined}"
      title="${refused ?? nothing}"
      @click="${ask(action)}"
    >
      ${
        action === 'stop'
          ? html`<icon-lucide-square></icon-lucide-square>Stop`
          : action === 'failed'
            ? html`<icon-lucide-rotate-ccw></icon-lucide-rotate-ccw>Run
                ${failed} failed`
            : html`<icon-lucide-play></icon-lucide-play>Run all`
      }
    </button>
    ${
      limit > 1
        ? html`<button
            class="parallel"
            role="switch"
            aria-checked="${parallel}"
            ?disabled="${running}"
            title="${
              parallel
                ? `Up to ${limit} suites run at once. Change it with parallel in your config`
                : 'Suites run one after the other'
            }"
            @click="${onParallel}"
          >
            Parallel<i></i>
          </button>`
        : nothing
    }
  </div>`
}
