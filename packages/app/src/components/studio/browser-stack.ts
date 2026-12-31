import { Element } from '@core/element'
import { css, html, nothing, type PropertyValues } from 'lit'
import { customElement, property, state } from 'lit/decorators.js'
import { guard } from 'lit/directives/guard.js'
import { repeat } from 'lit/directives/repeat.js'

import { STATE_ICON_STYLES, stateIcon } from '../sidebar/state-icon.js'
import { MOVE_MS } from '../../utils/motion.js'
import type { BrowserWindow } from './browser-windows.js'

/** How far apart two title bars lie. */
export const BAR_PX = 37
/** How much of its page a bar shows while it is pointed at. */
const LIFT_PX = 96
const TICK_MS = 100

const WORDS = { passed: 'Passed', failed: 'Failed' }

interface Bar {
  window: BrowserWindow
  /** How many bars up it lies. */
  at: number
  up: boolean
  /** How far behind the window in front it goes away. */
  depth?: number
}
interface Leaving {
  window: BrowserWindow
  after?: string
  depth: number
}

/** How long the test of a browser has been running, or how the browser ended. */
function wordOf({ state, lane }: BrowserWindow): string {
  if (state !== 'running') {
    return WORDS[state]
  }
  const first = lane.steps[0]?.command
  return first
    ? `${(Math.max(0, Date.now() - (first.startTime ?? first.timestamp)) / 1000).toFixed(1)} s`
    : ''
}

/** Its newest picture: of a test before, while the one it is at has none. */
function shotOf({ lane, lanes }: BrowserWindow): string | undefined {
  for (const { steps } of [lane, ...[...lanes].reverse()]) {
    for (let at = steps.length - 1; at >= 0; at--) {
      const { screenshot } = steps[at].command
      if (screenshot) {
        return screenshot.replace(/^data:[^,]*,/, '')
      }
    }
  }
  return undefined
}

/** The browsers behind the one in front, each by its title bar. It is slotted in the frame of the front one, and lies on its top edge. */
@customElement('wdio-devtools-browser-stack')
export class BrowserStack extends Element {
  static styles = [
    ...Element.styles,
    STATE_ICON_STYLES,
    css`
      :host {
        display: block;
        position: absolute;
        inset: 0 0 auto;
        z-index: -1;
        isolation: isolate;
        height: 0;
        /* A window goes on under the one before it, but not under the page. */
        clip-path: inset(-100vh -20px calc(-1 * var(--tuck, 12px)));
      }
      button {
        --aside: calc(var(--at) * min(14px, 2.5%));
        position: absolute;
        inset: calc(var(--at) * ${-BAR_PX}px) var(--aside) ${-LIFT_PX - 12}px;
        z-index: calc(-1 * var(--depth, var(--at)));
        overflow: hidden;
        display: flex;
        flex-direction: column;
        text-align: left;
        border-radius: 11px;
        color: var(--vscode-foreground);
        background: var(--float);
        box-shadow:
          0 0 0 1px var(--hairline),
          0 -6px 18px -8px rgb(0 0 0 / 0.35);
        transition:
          translate ${MOVE_MS}ms var(--ease-out),
          inset ${MOVE_MS}ms var(--ease-out);
      }
      /* It comes out from behind the window in front, where it goes back to as well. */
      @starting-style {
        button {
          inset: 0 0 ${-LIFT_PX - 12}px;
        }
      }
      button.up {
        translate: 0 ${-LIFT_PX}px;
      }
      .bar {
        position: relative;
        flex: none;
        display: flex;
        align-items: center;
        gap: 9px;
        height: ${BAR_PX - 1}px;
        padding: 0 13px;
        font-size: 12.5px;
        transition: background-color 0.25s;
      }
      [data-state='passed'] .bar {
        background: color-mix(
          in srgb,
          var(--vscode-charts-green) 14%,
          transparent
        );
      }
      [data-state='failed'] .bar {
        background: color-mix(
          in srgb,
          var(--vscode-charts-red) 16%,
          transparent
        );
      }
      [data-state='running']:hover .bar {
        background: var(--hover);
      }
      button:focus-visible {
        outline: none;
      }
      button:focus-visible .bar {
        border-radius: 11px 11px 0 0;
        box-shadow: inset 0 0 0 2px var(--accent);
      }
      .suite {
        flex: 1 1 25%;
        color: var(--vscode-descriptionForeground);
      }
      .test {
        flex: 0 1 auto;
      }
      .word {
        flex: none;
        font-size: 12px;
        font-weight: 500;
        font-variant-numeric: tabular-nums;
        color: var(--vscode-descriptionForeground);
      }
      .line {
        --colour: var(--vscode-charts-blue);
        position: absolute;
        left: 0;
        bottom: 0;
        width: 100%;
        height: 2px;
        background: var(--colour);
        transform-origin: left;
        transition: transform 0.4s var(--ease-out);
      }
      [data-state='passed'] .line {
        --colour: var(--vscode-charts-green);
      }
      [data-state='failed'] .line {
        --colour: var(--vscode-charts-red);
      }
      /* How many tests there are is not known. */
      .line.sweep {
        background: linear-gradient(
            90deg,
            transparent,
            var(--colour),
            transparent
          )
          0 0 / 40% 100% no-repeat;
        animation: sweep 1.6s linear infinite;
      }
      @keyframes sweep {
        from {
          background-position: -70% 0;
        }
        to {
          background-position: 170% 0;
        }
      }
      img {
        display: block;
        width: 100%;
        height: auto;
      }
      .none {
        padding: 34px 13px;
        text-align: center;
        font-size: 12px;
        color: var(--vscode-descriptionForeground);
      }
    `
  ]

  /** The nearest first. */
  @property({ attribute: false }) behind: readonly BrowserWindow[] = []

  /** The one in front of them. */
  @property() front?: string

  @state() private lifted?: string
  /** On their way into the window in front, each after the bar it lay behind. */
  @state() private leaving: Leaving[] = []

  #ticking?: ReturnType<typeof setInterval>

  disconnectedCallback(): void {
    super.disconnectedCallback()
    this.#tick(false)
  }

  #tick(on: boolean): void {
    if (!on) {
      clearInterval(this.#ticking)
      this.#ticking = undefined
    } else if (!this.#ticking) {
      this.#ticking = setInterval(() => this.requestUpdate(), TICK_MS)
    }
  }

  willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('behind')) {
      this.#leave(changed.get('behind') ?? [])
    }
    if (!this.behind.some(({ key }) => key === this.lifted)) {
      this.lifted = undefined
    }
  }

  #leave(before: readonly BrowserWindow[]): void {
    const isHere = (key: string) =>
      this.behind.some((window) => window.key === key)
    const gone: Leaving[] = before.flatMap((window, at) =>
      isHere(window.key)
        ? []
        : [
            {
              window,
              after: before[at - 1]?.key,
              // The next in front goes there over the others.
              depth: window.key === this.front ? 0 : at + 1
            }
          ]
    )
    this.leaving = [...this.leaving, ...gone].filter(
      ({ window }) => !isHere(window.key)
    )
    if (gone.length) {
      setTimeout(() => {
        this.leaving = this.leaving.filter((one) => !gone.includes(one))
      }, MOVE_MS)
    }
  }

  updated(): void {
    this.#tick(
      this.isConnected && this.behind.some(({ state }) => state === 'running')
    )
    const frame = this.parentElement
    const stage = frame?.parentElement
    if (!frame || !stage) {
      return
    }
    // What has no room over the stack to rise into has the page in front make way.
    const room = this.lifted
      ? frame.offsetTop + this.#restingTop(frame) - this.behind.length * BAR_PX
      : LIFT_PX
    frame.style.setProperty('--lowered', `${Math.max(0, LIFT_PX - room)}px`)
  }

  /** Where the page in front starts in its frame, but for how far it is lowered now. */
  #restingTop(frame: HTMLElement): number {
    const { paddingTop } = getComputedStyle(frame)
    const above = parseFloat(paddingTop) || 0
    const page = this.assignedSlot?.parentElement?.offsetHeight ?? 0
    return above + Math.max(0, (frame.clientHeight - above - page) / 2)
  }

  async #bringForward({ key, lane }: BrowserWindow): Promise<void> {
    const had = this.shadowRoot?.activeElement
    this.dispatchEvent(new CustomEvent('bring-forward', { detail: lane.uid }))
    // Its bar goes away as it comes to the front, and the keyboard stays among the bars.
    await new Promise(requestAnimationFrame)
    await this.updateComplete
    if (had && !this.behind.some((window) => window.key === key)) {
      this.shadowRoot
        ?.querySelector<HTMLElement>('button:not([inert])')
        ?.focus()
    }
  }

  #letGo = (): void => {
    this.lifted = undefined
  }

  render() {
    const up = this.behind.findIndex(({ key }) => key === this.lifted)
    const bars: Bar[] = this.behind.map((window, at) => ({
      window,
      at: at + 1,
      up: up >= 0 && at >= up
    }))
    // One that is put elsewhere in the list would start its way anew.
    for (const { window, after, depth } of this.leaving) {
      const at = bars.findIndex((bar) => bar.window.key === after)
      bars.splice(at + 1, 0, { window, at: 0, up: false, depth })
    }
    return repeat(
      bars,
      ({ window }) => window.key,
      (bar) => this.#renderBar(bar)
    )
  }

  #renderBar({ window, at, up, depth }: Bar) {
    const { key, state, suite, lane, progress } = window
    const lift = () => (this.lifted = key)
    const unknown = state === 'running' && progress === undefined
    // Moving, not entering: a window that slides under the pointer was not pointed at.
    return html`<button
      type="button"
      class="${up ? 'up' : ''}"
      style="--at: ${at}${depth === undefined ? '' : `; --depth: ${depth}`}"
      ?inert="${depth !== undefined}"
      data-state="${state}"
      aria-label="Bring to the front: ${lane.title}, ${suite}, ${state}"
      @click="${() => this.#bringForward(window)}"
      @pointermove="${lift}"
      @pointerleave="${this.#letGo}"
      @focus="${({ target }: FocusEvent) =>
        (target as HTMLElement).matches(':focus-visible') && lift()}"
      @blur="${this.#letGo}"
    >
      <span class="bar">
        ${stateIcon(state)}
        <span class="test truncate">${lane.title}</span>
        <span class="suite truncate">${suite}</span>
        <span class="word">${wordOf(window)}</span>
        <span
          class="line ${unknown ? 'sweep' : ''}"
          style="${unknown ? '' : `transform: scaleX(${progress ?? 1})`}"
        ></span>
      </span>
      ${key === this.lifted ? this.#renderPage(shotOf(window)) : nothing}
    </button>`
  }

  #renderPage(shot: string | undefined) {
    return shot
      ? guard(
          [shot],
          () => html`<img alt="" src="data:image/png;base64,${shot}" />`
        )
      : html`<span class="none">No picture of its page yet</span>`
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'wdio-devtools-browser-stack': BrowserStack
  }
}
