import { Element } from '@core/element'
import { css, html, nothing } from 'lit'
import { customElement, property, query, state } from 'lit/decorators.js'

import '~icons/mdi/play.js'
import '~icons/mdi/pause.js'
import '~icons/mdi/skip-previous.js'
import '~icons/mdi/skip-next.js'
import '~icons/mdi/bug-outline.js'

import { stepText } from './step-label.js'
import type { Story, StoryStep } from './story.js'
import { transportSkin } from './skins/playback.js'

export interface TransportEvents {
  'transport-seek': CustomEvent<number>
  'transport-do': CustomEvent<TransportAction>
}

export type TransportAction =
  'back' | 'play' | 'next' | 'speed' | 'failure' | 'follow'

/** The bar under a live run's page: playback, and the whole run as one strip, a piece per test. */
@customElement('wdio-devtools-transport')
export class StudioTransport extends Element {
  static styles = [
    ...Element.styles,
    css`
      :host {
        display: flex;
        align-items: center;
        gap: 6px;
        box-sizing: border-box;
        height: 60px;
        padding: 0 12px;
        border-radius: 18px;
        color: var(--vscode-foreground);
        background: var(--vscode-sideBar-background);
        box-shadow:
          0 0 0 1px var(--hairline),
          0 22px 60px -16px rgb(0 0 0 / 0.6);
      }
      button {
        display: grid;
        place-items: center;
        flex: none;
        width: 34px;
        height: 34px;
        border-radius: 11px;
        cursor: pointer;
        font-size: 17px;
        color: var(--vscode-descriptionForeground);
        transition:
          background-color 0.15s,
          color 0.15s,
          transform 0.15s var(--ease-out);
      }
      button:hover {
        color: var(--vscode-foreground);
        background: var(--raised);
      }
      button:active {
        transform: scale(0.92);
      }
      button[aria-pressed='true'] {
        color: var(--accent);
      }
      button.play {
        width: 40px;
        height: 40px;
        border-radius: 50%;
        font-size: 21px;
        color: var(--accent-foreground);
        background: var(--accent);
      }
      button.play:hover {
        background: var(--accent-hover);
      }
      button.text {
        width: auto;
        min-width: 38px;
        padding: 0 8px;
        font-size: 12px;
        font-variant-numeric: tabular-nums;
      }
      button.failure {
        color: var(--vscode-charts-red);
      }
      button.live {
        display: flex;
        gap: 7px;
        color: var(--vscode-foreground);
      }
      .live-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: var(--accent);
      }
      .middle {
        flex: 1;
        min-width: 60px;
        padding: 0 8px;
      }
      .now {
        display: flex;
        gap: 10px;
        height: 20px;
        font-size: 12px;
        line-height: 20px;
        white-space: nowrap;
      }
      .now .action {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .now .count {
        color: var(--vscode-descriptionForeground);
        font-variant-numeric: tabular-nums;
      }
      .strip {
        position: relative;
        height: 22px;
        cursor: pointer;
        touch-action: none;
        border-radius: 6px;
      }
      .strip:focus-visible {
        outline: 2px solid var(--accent);
        outline-offset: 2px;
      }
      .test {
        position: absolute;
        top: 8px;
        height: 6px;
        box-sizing: border-box;
        background: color-mix(
            in srgb,
            var(--tone, var(--vscode-foreground)) 42%,
            transparent
          )
          padding-box;
        border-radius: 4px;
        transition:
          top 0.15s var(--ease-out),
          height 0.15s var(--ease-out);
      }
      /* Past this many the gaps between them would be all there is. */
      .strip:not([data-many]) .test {
        border-right: 2px solid transparent;
      }
      .strip:hover .test {
        top: 6px;
        height: 10px;
      }
      .test[data-state='passed'] {
        --tone: var(--vscode-charts-green);
      }
      .test[data-state='failed'] {
        z-index: 1;
        min-width: 4px;
        --tone: var(--vscode-charts-red);
      }
      .test[data-state='running'] {
        --tone: var(--accent);
      }
      .fail {
        position: absolute;
        top: 4px;
        width: 3px;
        height: 14px;
        margin-left: -1.5px;
        border-radius: 2px;
        background: var(--vscode-charts-red);
      }
      .head {
        position: absolute;
        top: 1px;
        left: 0;
        width: 100%;
        height: 20px;
        pointer-events: none;
        transition: transform 0.28s var(--ease-out);
      }
      .strip[data-scrubbing] .head {
        transition: none;
      }
      .head::before {
        content: '';
        position: absolute;
        left: -2px;
        width: 4px;
        height: 20px;
        border-radius: 3px;
        background: var(--vscode-foreground);
        box-shadow: 0 0 0 2px var(--vscode-sideBar-background);
      }
      .peek {
        position: absolute;
        bottom: 34px;
        width: 208px;
        margin-left: -104px;
        overflow: hidden;
        border-radius: 12px;
        background: var(--vscode-sideBar-background);
        box-shadow:
          0 0 0 1px var(--hairline),
          0 18px 40px -10px rgb(0 0 0 / 0.6);
        pointer-events: none;
        animation: rise 0.16s var(--ease-out);
      }
      @keyframes rise {
        from {
          opacity: 0;
          transform: translateY(6px);
        }
      }
      .peek img {
        display: block;
        width: 100%;
        max-height: 170px;
        object-fit: cover;
        object-position: top;
      }
      .peek div {
        padding: 6px 10px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 11.5px;
        line-height: 16px;
      }
      .peek small {
        display: block;
        overflow: hidden;
        text-overflow: ellipsis;
        color: var(--vscode-descriptionForeground);
      }
    `,
    ...transportSkin
  ]

  @property({ attribute: false }) story!: Story
  /** A step's picture once it is made. */
  @property({ attribute: false }) pictureOf!: (
    step: StoryStep
  ) => string | undefined
  @property({ type: Number }) active?: number
  @property({ type: Boolean }) playing = false
  @property({ type: Number }) speed = 1
  /** Whether a failure can be gone to. */
  @property({ type: Boolean }) failing = false
  /** Set while tests run: whether the view keeps up with them. */
  @property({ attribute: false }) following?: boolean

  @state() private peeked?: number
  @state() private scrubbing = false

  @query('.strip') strip!: HTMLElement

  #do(action: TransportAction) {
    return () =>
      this.dispatchEvent(new CustomEvent('transport-do', { detail: action }))
  }

  get #total(): number {
    return Math.max(1, this.story.steps.length)
  }

  #at(index: number): number {
    return ((index + 0.5) / this.#total) * 100
  }

  #stepUnder(event: PointerEvent): number {
    const { left, width } = this.strip.getBoundingClientRect()
    const share = (event.clientX - left) / Math.max(1, width)
    return Math.min(
      this.#total - 1,
      Math.max(0, Math.floor(share * this.#total))
    )
  }

  #seek(index: number): void {
    if (index !== this.active && this.story.steps.length) {
      this.dispatchEvent(new CustomEvent('transport-seek', { detail: index }))
    }
  }

  #press = (event: PointerEvent): void => {
    this.strip.setPointerCapture(event.pointerId)
    this.scrubbing = true
    this.#seek(this.#stepUnder(event))
  }

  #move = (event: PointerEvent): void => {
    this.peeked = this.#stepUnder(event)
    if (this.scrubbing) {
      this.#seek(this.peeked)
    }
  }

  #release = (): void => {
    this.scrubbing = false
  }

  #leave = (): void => {
    this.scrubbing = false
    this.peeked = undefined
  }

  render() {
    const { steps } = this.story
    const step = this.active === undefined ? undefined : steps[this.active]
    return html`
      ${this.#button('back', 'Previous step', html`<icon-mdi-skip-previous></icon-mdi-skip-previous>`)}
      <button
        class="play"
        aria-label="${this.playing ? 'Pause' : 'Play the run'}"
        title="${this.playing ? 'Pause' : 'Play the run'} (Space)"
        @click="${this.#do('play')}"
      >
        ${
          this.playing
            ? html`<icon-mdi-pause></icon-mdi-pause>`
            : html`<icon-mdi-play></icon-mdi-play>`
        }
      </button>
      ${this.#button('next', 'Next step', html`<icon-mdi-skip-next></icon-mdi-skip-next>`)}
      <div class="middle">
        <div class="now">
          <span class="action"
            >${step ? stepText(step.command) : 'Pick a step, or press play'}</span
          >
          <span class="count"
            >${step ? `${step.index + 1} of ${steps.length}` : `${steps.length} steps`}</span
          >
        </div>
        ${this.#renderStrip(step)}
      </div>
      <button
        class="text"
        title="Playback speed"
        aria-label="Playback speed ${this.speed} times"
        @click="${this.#do('speed')}"
      >
        ${this.speed}×
      </button>
      ${this.#renderLive()}
      ${
        this.failing
          ? this.#button(
              'failure',
              'Go to the failure (F)',
              html`<icon-mdi-bug-outline></icon-mdi-bug-outline>`,
              'failure'
            )
          : nothing
      }
    `
  }

  #button(
    action: TransportAction,
    label: string,
    icon: unknown,
    className = ''
  ) {
    return html`<button
      class="${className}"
      title="${label}"
      aria-label="${label}"
      @click="${this.#do(action)}"
    >
      ${icon}
    </button>`
  }

  #renderLive() {
    if (this.following === undefined) {
      return nothing
    }
    return html`<button
      class="text live"
      title="Keep the running test in view"
      aria-pressed="${this.following}"
      @click="${this.#do('follow')}"
    >
      <span class="live-dot"></span>${this.following ? 'Following' : 'Follow'}
    </button>`
  }

  #renderStrip(step: StoryStep | undefined) {
    const { lanes, steps } = this.story
    return html`<div
      class="strip"
      role="slider"
      tabindex="0"
      aria-label="Step of the run"
      aria-valuemin="1"
      aria-valuemax="${steps.length}"
      aria-valuenow="${(step?.index ?? 0) + 1}"
      aria-valuetext="${step ? stepText(step.command) : 'No step picked'}"
      ?data-scrubbing="${this.scrubbing}"
      ?data-many="${lanes.length > 60}"
      @pointerdown="${this.#press}"
      @pointermove="${this.#move}"
      @pointerup="${this.#release}"
      @pointerleave="${this.#leave}"
    >
      ${lanes.map(({ steps: own, state }) =>
        own.length
          ? html`<div
              class="test"
              data-state="${state}"
              style="left: ${(own[0].index / this.#total) * 100}%; width: ${(own.length / this.#total) * 100}%"
            ></div>`
          : nothing
      )}
      ${steps
        .filter(({ failed }) => failed)
        .map(
          ({ index }) =>
            html`<div class="fail" style="left: ${this.#at(index)}%"></div>`
        )}
      ${
        step
          ? html`<div
              class="head"
              style="transform: translateX(${this.#at(step.index)}%)"
            ></div>`
          : nothing
      }
      ${this.#renderPeek()}
    </div>`
  }

  #renderPeek() {
    const step =
      this.peeked === undefined ? undefined : this.story.steps[this.peeked]
    if (!step) {
      return nothing
    }
    const { title } = this.story.lanes[step.lane]
    const picture = this.pictureOf(step)
    return html`<div class="peek" style="left: ${this.#at(step.index)}%">
      ${picture ? html`<img src="${picture}" alt="" />` : nothing}
      <div>${stepText(step.command)}<small>${title}</small></div>
    </div>`
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'wdio-devtools-transport': StudioTransport
  }
}
