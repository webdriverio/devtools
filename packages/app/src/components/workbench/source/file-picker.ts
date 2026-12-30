import { Element } from '@core/element'
import { html, nothing, type PropertyValues, type TemplateResult } from 'lit'
import { customElement, property, query, state } from 'lit/decorators.js'

import { fileBasename, folderLabel } from '../call-source.js'
import { filePickerStyles } from './file-picker-styles.js'

import '~icons/mdi/check.js'
import '~icons/mdi/chevron-down.js'

const COMPONENT = 'wdio-devtools-file-picker'
/** A list longer than this gets a box to find a file in. */
const SEARCH_ABOVE = 8
/** Characters a long name always keeps at its end, so `….steps.ts` stays readable. */
const NAME_TAIL = 9

/** The command the panel is following, and where it was called. */
export interface SourceStep {
  file: string
  line: number
  command: string
  failed: boolean
}

export interface FilePickDetail {
  file: string
}

/** The open file's name; with more than one file, a button that lists them all, the step's own first. */
@customElement(COMPONENT)
export class DevtoolsFilePicker extends Element {
  @property({ attribute: false }) files: readonly string[] = []
  @property({ type: String }) active = ''
  @property({ attribute: false }) step?: SourceStep

  @state() private open = false
  @state() private query = ''
  /** The file the arrow keys are on. */
  @state() private at = ''

  @query('.opener') opener!: HTMLButtonElement
  @query('input') input?: HTMLInputElement
  @query('[role="listbox"]') list?: HTMLElement

  /** Each file's folder, worked out once: naming one compares it with all the others. */
  #folders = new Map<string, string>()

  static styles = [...Element.styles, filePickerStyles]

  willUpdate(changed: PropertyValues) {
    if (changed.has('files')) {
      this.#folders = new Map(
        this.files.map((file) => [file, folderLabel(file, this.files)])
      )
    }
  }

  #folderOf(file: string): string {
    return this.#folders.get(file) ?? folderLabel(file, this.files)
  }

  get #searchable(): boolean {
    return this.files.length > SEARCH_ABOVE
  }

  /** The files to list, the step's own first. */
  get #rows(): string[] {
    const step = this.step?.file
    const files = step
      ? [step, ...this.files.filter((file) => file !== step)]
      : this.files
    const word = this.query.trim().toLowerCase()
    return files.filter((file) =>
      `${this.#folderOf(file)}/${fileBasename(file)}`
        .toLowerCase()
        .includes(word)
    )
  }

  updated(changed: PropertyValues) {
    if (changed.has('open') && this.open) {
      ;(this.input ?? this.list)?.focus()
    }
    if (this.open && changed.has('at')) {
      this.list?.querySelector('.at')?.scrollIntoView({ block: 'nearest' })
    }
  }

  #toggle() {
    if (this.open) {
      this.#close()
      return
    }
    this.query = ''
    this.at = this.active
    this.open = true
  }

  #close() {
    this.open = false
    this.opener.focus()
  }

  #pick(file: string | undefined) {
    if (!file) {
      return
    }
    this.#close()
    this.dispatchEvent(
      new CustomEvent<FilePickDetail>('file-pick', { detail: { file } })
    )
  }

  #search(query: string) {
    this.query = query
    this.at = this.#rows[0] ?? ''
  }

  #onKeyDown(event: KeyboardEvent) {
    // The page's own shortcuts stay out of the list.
    if (!event.metaKey && !event.ctrlKey) {
      event.stopPropagation()
    }
    const rows = this.#rows
    const at = rows.indexOf(this.at)
    const last = rows.length - 1
    // In the search box Home and End belong to the text.
    const to: Record<string, number> = {
      ArrowDown: at === last ? 0 : at + 1,
      ArrowUp: at <= 0 ? last : at - 1,
      ...(this.#searchable ? {} : { Home: 0, End: last })
    }
    if (event.key in to) {
      this.at = rows[to[event.key]] ?? ''
    } else if (event.key === 'Escape') {
      this.#close()
    } else if (
      (event.key === 'Enter' && !event.isComposing) ||
      (event.key === ' ' && !this.#searchable)
    ) {
      this.#pick(rows[at])
    } else {
      return
    }
    event.preventDefault()
  }

  #onFocusOut(event: FocusEvent) {
    if (!this.shadowRoot?.contains(event.relatedTarget as Node | null)) {
      this.open = false
    }
  }

  /** A press on the list or its button leaves the focus where it is, so only one outside closes it. */
  #keepFocus(event: Event) {
    if (event.target !== this.input) {
      event.preventDefault()
    }
  }

  #renderName(): TemplateResult {
    const name = fileBasename(this.active)
    return html`<span class="name"
      ><span class="cut">${name.slice(0, -NAME_TAIL)}</span
      ><span>${name.slice(-NAME_TAIL)}</span></span
    >`
  }

  #renderRow(file: string, index: number): TemplateResult {
    const step = this.step?.file === file ? this.step : undefined
    return html`<div
      id="file-${index}"
      role="option"
      class="${step ? 'step' : ''} ${file === this.at ? 'at' : ''}"
      aria-selected="${file === this.active}"
      title="${file}"
      @pointermove="${() => (this.at = file)}"
      @click="${() => this.#pick(file)}"
    >
      <span class="mark"
        >${
          step
            ? html`<span class="dot ${step.failed ? 'failed' : ''}"></span>`
            : file === this.active
              ? html`<icon-mdi-check></icon-mdi-check>`
              : nothing
        }</span
      >
      <span class="base">${fileBasename(file)}</span>
      <span class="folder">${this.#folderOf(file)}</span>
      ${
        step
          ? html`<span class="command ${step.failed ? 'failed' : ''}"
              >${step.command} L${step.line}</span
            >`
          : nothing
      }
    </div>`
  }

  #renderList(): TemplateResult {
    const rows = this.#rows
    const at = rows.indexOf(this.at)
    const active = at === -1 ? nothing : `file-${at}`
    return html`<div
      id="files"
      class="popup"
      role="${this.#searchable ? 'dialog' : nothing}"
      aria-label="${this.#searchable ? 'Files in this run' : nothing}"
      @keydown="${this.#onKeyDown}"
      @mousedown="${this.#keepFocus}"
    >
      ${
        this.#searchable
          ? html`<input
              type="text"
              role="combobox"
              aria-expanded="true"
              aria-autocomplete="list"
              aria-controls="list"
              aria-activedescendant="${active}"
              aria-label="Find a file"
              placeholder="Find a file"
              .value="${this.query}"
              @input="${(event: InputEvent) => this.#search((event.target as HTMLInputElement).value)}"
            />`
          : nothing
      }
      <div
        id="list"
        role="listbox"
        aria-label="Files in this run"
        tabindex="${this.#searchable ? -1 : 0}"
        aria-activedescendant="${this.#searchable ? nothing : active}"
      >
        ${rows.map((file, index) => this.#renderRow(file, index))}
      </div>
      ${rows.length ? nothing : html`<p>No file with that name</p>`}
    </div>`
  }

  render() {
    if (this.files.length < 2) {
      return html`<span class="only" title="${this.active}"
        >${this.#renderName()}</span
      >`
    }
    return html`<div class="picker" @focusout="${this.#onFocusOut}">
      <button
        class="opener"
        aria-haspopup="${this.#searchable ? 'dialog' : 'listbox'}"
        aria-expanded="${this.open}"
        aria-controls="${this.open ? 'files' : nothing}"
        aria-label="${fileBasename(this.active)}, choose another of ${this.files.length} files"
        title="${this.active}"
        @mousedown="${this.#keepFocus}"
        @click="${this.#toggle}"
      >
        ${this.#renderName()}<icon-mdi-chevron-down></icon-mdi-chevron-down>
      </button>
      ${this.open ? this.#renderList() : nothing}
    </div>`
  }
}

declare global {
  interface HTMLElementTagNameMap {
    [COMPONENT]: DevtoolsFilePicker
  }
}
