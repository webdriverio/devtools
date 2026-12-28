import { Element } from '@core/element'
import { html, css, type TemplateResult } from 'lit'
import { customElement, state } from 'lit/decorators.js'

import { emit, KBD } from '../../controller/keyboard.js'
import {
  PLAYER_RESTART_EVENT,
  PLAYER_SPEED_EVENT,
  PLAYER_STATE_EVENT,
  SPEEDS,
  type PlayerState
} from './trace-timeline-constants.js'
import { formatTimecode } from './trace-timeline-utils.js'

import '~icons/mdi/play.js'
import '~icons/mdi/pause.js'
import '~icons/mdi/skip-previous.js'
import '~icons/mdi/skip-next.js'
import '~icons/mdi/restart.js'
import { controlsSkin } from '../studio/skins/playback.js'

const COMPONENT = 'wdio-devtools-trace-player-controls'

/** Playback controls bar; drives the timeline via window events and mirrors its broadcast state. */
@customElement(COMPONENT)
export class TracePlayerControls extends Element {
  @state() playerState: PlayerState = {
    currentMs: 0,
    duration: 0,
    playing: false,
    speed: 1
  }

  static styles = [
    ...Element.styles,
    css`
      :host {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
        align-items: center;
        gap: 12px;
        color: var(--vscode-foreground);
      }
      .where {
        display: flex;
        align-items: center;
        gap: 4px;
        min-width: 0;
      }
      time {
        flex: none;
        font: 600 13px var(--vscode-editor-font-family);
        font-variant-numeric: tabular-nums;
      }
      time + time {
        font-weight: 400;
        color: var(--vscode-descriptionForeground);
      }
      .transport {
        display: flex;
        align-items: center;
        gap: 4px;
      }
      button {
        display: grid;
        place-items: center;
        width: 30px;
        height: 30px;
        border-radius: 50%;
        color: var(--vscode-descriptionForeground);
        transition:
          background-color 0.15s,
          color 0.15s,
          scale var(--glide);
      }
      button:hover {
        color: var(--vscode-foreground);
        background: var(--raised);
      }
      button:active {
        scale: 0.9;
      }
      button:focus-visible,
      select:focus-visible {
        outline: 2px solid var(--accent);
        outline-offset: 2px;
      }
      button > * {
        width: 18px;
        height: 18px;
      }
      .play {
        width: 36px;
        height: 36px;
        margin-inline: 4px;
        color: var(--accent-foreground);
        background: var(--accent);
      }
      .play:hover {
        color: var(--accent-foreground);
        background: var(--accent-hover);
      }
      .play > * {
        width: 22px;
        height: 22px;
        transition:
          opacity 0.18s,
          scale var(--glide);
      }
      /* The icon swapped in grows into place. */
      @starting-style {
        .play > * {
          opacity: 0;
          scale: 0.5;
        }
      }
      select {
        justify-self: end;
        height: 26px;
        padding: 0 6px;
        border-radius: 8px;
        font-size: 12px;
        color: var(--vscode-foreground);
        background: var(--raised);
        cursor: pointer;
      }
    `,
    ...controlsSkin
  ]

  connectedCallback(): void {
    super.connectedCallback()
    window.addEventListener(PLAYER_STATE_EVENT, this.#onState)
  }

  disconnectedCallback(): void {
    super.disconnectedCallback()
    window.removeEventListener(PLAYER_STATE_EVENT, this.#onState)
  }

  #onState = (event: Event): void => {
    this.playerState = (event as CustomEvent<PlayerState>).detail
  }

  #button(
    title: string,
    icon: TemplateResult,
    onClick: () => void,
    extra = ''
  ): TemplateResult {
    return html`<button
      class="${extra}"
      title="${title}"
      aria-label="${title}"
      @click="${onClick}"
    >
      ${icon}
    </button>`
  }

  #renderSpeedSelect(speed: number): TemplateResult {
    return html`
      <select
        title="Playback speed"
        aria-label="Playback speed"
        @change="${(event: Event) =>
          emit(PLAYER_SPEED_EVENT, {
            value: Number((event.target as HTMLSelectElement).value)
          })}"
      >
        ${SPEEDS.map(
          (value) =>
            html`<option value="${value}" ?selected="${value === speed}">
              ${value}×
            </option>`
        )}
      </select>
    `
  }

  render() {
    const { currentMs, duration, playing, speed } = this.playerState
    return html`
      <div class="where">
        <time>${formatTimecode(currentMs)}</time>
        <time>/ ${formatTimecode(duration)}</time>
        <slot></slot>
      </div>
      <div class="transport">
        ${this.#button(
          'Restart',
          html`<icon-mdi-restart></icon-mdi-restart>`,
          () => emit(PLAYER_RESTART_EVENT)
        )}
        ${this.#button(
          'Previous action',
          html`<icon-mdi-skip-previous></icon-mdi-skip-previous>`,
          () => emit(KBD.step, { dir: -1 })
        )}
        ${this.#button(
          playing ? 'Pause' : 'Play',
          playing
            ? html`<icon-mdi-pause></icon-mdi-pause>`
            : html`<icon-mdi-play></icon-mdi-play>`,
          () => emit(KBD.togglePlay),
          'play'
        )}
        ${this.#button(
          'Next action',
          html`<icon-mdi-skip-next></icon-mdi-skip-next>`,
          () => emit(KBD.step, { dir: 1 })
        )}
      </div>
      ${this.#renderSpeedSelect(speed)}
    `
  }
}

declare global {
  interface HTMLElementTagNameMap {
    [COMPONENT]: TracePlayerControls
  }
}
