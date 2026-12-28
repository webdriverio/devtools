import { Element } from '@core/element'
import { css, html, nothing } from 'lit'
import { customElement, property, state } from 'lit/decorators.js'
import { styleMap } from 'lit/directives/style-map.js'

/** What a button asked for, on its way. */
export interface ButtonProgress {
  label: string
  /** From 0 to 1; left out where nobody can say how far it is. */
  share?: number
  /** It is there. */
  done?: boolean
}

/** How long the full bar stands before it is a button again. */
export const FULL_BAR_MS = 260
/** How long the button then says that it is done. */
const DONE_MS = 1100

type Stage = 'rest' | 'busy' | 'done'

/** A button that flattens into the progress bar of what it started, and stands up as a button again.
 *
 *  Its content is what it shows at rest, `slot="done"` what it shows for a moment after. `--button-width`, `-height`,
 *  `-radius`, `-fill`, `-hover` and `-ink` are the button at rest; `--bar-width`, `-fill`, `-ink` and `-lift` the bar, and the button it stands up as. */
@customElement('wdio-devtools-progress-button')
export class DevtoolsProgressButton extends Element {
  /** The button's name, where its content says none. */
  @property() name = ''

  @property({ attribute: false }) progress?: ButtonProgress

  @state() stage: Stage = 'rest'

  /** The last share told: a step that cannot be measured leaves the bar where it was. */
  #share = 0
  #timer?: ReturnType<typeof setTimeout>

  static styles = [
    ...Element.styles,
    css`
      :host {
        --bar-height: 6px;
        position: relative;
        display: inline-grid;
        place-items: center;
        width: var(--button-width);
        height: var(--button-height);
        transition:
          width 0.34s var(--ease-out),
          margin 0.34s var(--ease-out);
      }
      button {
        position: relative;
        display: grid;
        place-items: center;
        width: 100%;
        height: 100%;
        overflow: hidden;
        border-radius: var(--button-radius);
        color: var(--button-ink);
        background: var(--button-fill);
        font: inherit;
        white-space: nowrap;
        cursor: pointer;
        transition:
          background-color 0.24s,
          color 0.24s,
          height 0.28s var(--ease-out),
          border-radius 0.28s var(--ease-out),
          translate 0.28s var(--ease-out),
          scale 0.15s ease-out;
      }
      button:hover {
        background: var(--button-hover);
      }
      button:active {
        scale: 0.97;
      }
      :host([data-stage='busy']) {
        width: var(--bar-width);
        pointer-events: none;
      }
      :host([data-stage='busy']) button {
        height: var(--bar-height);
        border-radius: calc(var(--bar-height) / 2);
        translate: 0 calc(-1 * var(--bar-lift, 0px));
        scale: none;
        background: color-mix(
          in srgb,
          var(--vscode-foreground) 13%,
          transparent
        );
        /* Wide first, then flat. */
        transition:
          background-color 0.16s,
          height 0.26s 0.08s var(--ease-out),
          border-radius 0.26s 0.08s var(--ease-out),
          translate 0.26s 0.08s var(--ease-out);
      }

      /* The full bar stands up as a button of its colour. */
      :host([data-stage='done']) button {
        color: var(--bar-ink, var(--button-ink));
        background: var(--bar-fill, var(--button-fill));
        transition:
          height 0.28s var(--ease-out),
          border-radius 0.28s var(--ease-out),
          translate 0.28s var(--ease-out);
      }

      .face {
        grid-area: 1 / 1;
        display: flex;
        align-items: center;
        gap: 6px;
        opacity: 0;
        transition: opacity 0.1s;
      }
      :host([data-stage='rest']) .rest,
      :host([data-stage='done']) .done {
        opacity: 1;
        transition: opacity 0.18s 0.12s;
      }

      .bar,
      .fill {
        position: absolute;
        inset: 0;
        overflow: hidden;
        border-radius: inherit;
      }
      .fill {
        background: var(--bar-fill, var(--button-fill));
        translate: calc((var(--share) - 1) * 100%) 0;
        transition: translate 0.2s ease-out;
      }
      /* How far this step is cannot be told, so a light runs along the bar. */
      [data-unmeasured]::after {
        content: '';
        position: absolute;
        inset: 0;
        background: linear-gradient(
          90deg,
          transparent 25%,
          color-mix(in srgb, var(--vscode-editor-background) 60%, transparent)
            50%,
          transparent 75%
        );
        animation: run-along 1.1s linear infinite;
      }
      @keyframes run-along {
        from {
          translate: -75% 0;
        }
        to {
          translate: 75% 0;
        }
      }

      .said {
        position: absolute;
        inset: calc(50% + var(--bar-height) / 2 + 5px - var(--bar-lift, 0px)) 0
          auto;
        display: flex;
        justify-content: space-between;
        font-size: var(--said-size, 12px);
        font-weight: 400;
        line-height: 1.3;
        white-space: nowrap;
        color: var(--vscode-descriptionForeground);
        pointer-events: none;
        opacity: 0;
      }
      :host([data-stage='busy']) .said {
        opacity: 1;
        transition: opacity 0.18s 0.16s;
      }
      .share {
        margin-left: auto;
        font-variant-numeric: tabular-nums;
      }
    `
  ]

  disconnectedCallback(): void {
    super.disconnectedCallback()
    this.#turn('rest')
  }

  willUpdate(changed: Map<PropertyKey, unknown>): void {
    if (changed.has('progress')) {
      this.#follow(changed.get('progress') as ButtonProgress | undefined)
    }
    this.dataset.stage = this.stage
  }

  #follow(before?: ButtonProgress): void {
    const { progress } = this
    if (progress) {
      this.#share = progress.share ?? (before ? this.#share : 0)
      this.#turn('busy')
    } else if (before?.done) {
      this.#timer = setTimeout(() => {
        this.#turn('done')
        this.#timer = setTimeout(() => this.#turn('rest'), DONE_MS)
      }, FULL_BAR_MS)
    } else {
      this.#turn('rest')
    }
  }

  #turn(stage: Stage): void {
    clearTimeout(this.#timer)
    this.stage = stage
  }

  // Heard before the listeners on the element itself, so a second press asks for nothing.
  #onClick(event: Event): void {
    if (this.stage === 'busy') {
      event.stopImmediatePropagation()
    }
  }

  get #unmeasured(): boolean {
    return Boolean(this.progress) && this.progress?.share === undefined
  }

  /** Nothing yet is a number too; one that a later step would only leave standing is not. */
  get #percent(): string {
    return this.#unmeasured && this.#share
      ? ''
      : `${Math.round(this.#share * 100)}%`
  }

  #bar() {
    return html`<span
      class="bar"
      ?data-unmeasured="${this.#unmeasured}"
      style="${styleMap({ '--share': String(this.#share) })}"
      ><span class="fill"></span
    ></span>`
  }

  render() {
    const { progress, stage } = this
    const busy = stage === 'busy'
    return html`<button
        title="${this.name}"
        aria-label="${progress?.label ?? (this.name || nothing)}"
        aria-disabled="${busy}"
        @click="${this.#onClick}"
      >
        <span class="face rest"><slot></slot></span>
        <span class="face done"><slot name="done"></slot></span>
        ${busy ? this.#bar() : nothing}
      </button>
      <span class="said">
        <span class="phase" role="status">${progress?.label}</span>
        <span class="share" aria-hidden="true">${this.#percent}</span>
      </span>`
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'wdio-devtools-progress-button': DevtoolsProgressButton
  }
}
