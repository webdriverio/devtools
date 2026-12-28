import { Element } from '@core/element'
import { html, css, nothing } from 'lit'
import { customElement, property, query, state } from 'lit/decorators.js'

import '~icons/mdi/arrow-up.js'

import { TRACE_FILE_ACCEPT } from '../../controller/constants.js'
import {
  announceTraceSources,
  takePickedSources
} from '../../utils/trace-file.js'
import '../progress-button.js'
import type { ButtonProgress } from '../progress-button.js'
import { landingSkin } from '../studio/skins/landing.js'

/** Landing screen of the hosted trace player: pick or drop trace zips or a folder of them. */
@customElement('wdio-devtools-open-trace')
export class DevtoolsOpenTrace extends Element {
  @property() error?: string

  /** The trace asked for here, on its way. */
  @property({ attribute: false }) progress?: ButtonProgress

  @state() dragging = false

  @query('input[type="file"]') input?: HTMLInputElement

  static styles = [
    ...Element.styles,
    css`
      :host {
        display: flex;
        width: 100%;
        height: calc(100% - 40px);
      }

      .drop {
        border: 2px dashed var(--vscode-panel-border);
        border-radius: 12px;
        padding: 40px 48px;
        text-align: center;
        transition: border-color 120ms;
      }

      .drop.dragging {
        border-color: var(--accent);
      }

      wdio-devtools-progress-button {
        --button-fill: var(--accent);
        --button-hover: var(--accent-hover);
        --button-ink: var(--accent-foreground);
        --button-width: 142px;
        --button-height: 38px;
        --button-radius: 6px;
        --bar-width: min(300px, 100%);
        margin-top: 16px;
        font-weight: 600;
      }

      .error {
        color: var(--vscode-charts-red);
      }

      .muted {
        color: var(--vscode-descriptionForeground);
      }

      code {
        font-family: var(--vscode-editor-font-family, monospace);
      }
    `,
    landingSkin
  ]

  #onDragOver(event: DragEvent) {
    event.preventDefault()
    this.dragging = true
  }

  #onDragLeave(event: DragEvent) {
    // Moving onto a child fires `dragleave` on the parent too.
    const target = event.currentTarget as Node
    if (!target.contains(event.relatedTarget as Node | null)) {
      this.dragging = false
    }
  }

  // Left to bubble: the app opens a drop anywhere on the window, this one included.
  #onDrop(event: DragEvent) {
    event.preventDefault()
    this.dragging = false
  }

  #onPick(input?: HTMLInputElement) {
    announceTraceSources(this, takePickedSources(input))
  }

  // A picker takes files or folders, never both, so folders come in by drop.
  #pickers() {
    return html`
      <wdio-devtools-progress-button
        .progress="${this.progress}"
        @click="${() => this.input?.click()}"
        >Open traces <icon-mdi-arrow-up></icon-mdi-arrow-up
        ><span slot="done">Opened</span></wdio-devtools-progress-button
      >
      <input
        type="file"
        accept="${TRACE_FILE_ACCEPT}"
        multiple
        hidden
        @change="${() => this.#onPick(this.input)}"
      />
    `
  }

  render() {
    return html`
      <div
        class="landing h-full flex-1 bg-sideBarBackground flex flex-col justify-center items-center gap-6 p-4"
        @dragover="${this.#onDragOver}"
        @dragleave="${this.#onDragLeave}"
        @drop="${this.#onDrop}"
      >
        <img src="/robot.png" width="120" alt="" />
        <h2 class="text-3xl font-bold">WebdriverIO Trace Viewer</h2>
        <div class="drop ${this.dragging ? 'dragging' : ''}">
          <p class="text-lg">Drop trace .zip files or a folder of them here</p>
          ${this.#pickers()}
        </div>
        ${
          this.error
            ? html`<p class="error" role="alert">${this.error}</p>`
            : nothing
        }
        <p class="muted text-sm max-w-xl text-center">
          Traces are opened in this browser tab and never leave your machine. To
          open them offline, run
          <code>npx show-trace trace.zip</code> (or a folder of traces) in a
          project with WebdriverIO DevTools installed.
        </p>
      </div>
    `
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'wdio-devtools-open-trace': DevtoolsOpenTrace
  }
}
