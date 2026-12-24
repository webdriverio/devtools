import { Element } from '@core/element'
import { html, nothing, type TemplateResult } from 'lit'
import { customElement, property, query, state } from 'lit/decorators.js'
import { consume } from '@lit/context'
import type {
  CommandLog,
  ConsoleLog,
  NetworkRequest,
  TraceActionChild
} from '@wdio/devtools-shared'

import {
  actionGroupsContext,
  commandContext,
  consoleLogContext,
  networkRequestContext,
  suiteContext
} from '../../controller/context.js'
import type { TraceRunEntry } from '../../controller/trace-run.js'
import type { SuiteStatsFragment } from '../../controller/types.js'
import { openTarget } from './open-target.js'
import {
  SearchIndex,
  type SearchGroup,
  type SearchItem
} from './search-items.js'
import { searchStyles } from './search-styles.js'

import '~icons/mdi/magnify.js'
import { searchSkin } from '../studio/skins/dialogs.js'

const COMPONENT = 'wdio-devtools-search'

/** One box over everything the run on screen recorded; picking a result opens it in its own panel. */
@customElement(COMPONENT)
export class DevtoolsSearch extends Element {
  @consume({ context: commandContext, subscribe: true })
  commands: CommandLog[] | undefined = undefined

  @consume({ context: networkRequestContext, subscribe: true })
  requests: NetworkRequest[] | undefined = undefined

  @consume({ context: consoleLogContext, subscribe: true })
  logs: ConsoleLog[] | undefined = undefined

  @consume({ context: suiteContext, subscribe: true })
  suites: Record<string, SuiteStatsFragment>[] | undefined = undefined

  @consume({ context: actionGroupsContext, subscribe: true })
  groups?: TraceActionChild[]

  @property({ attribute: false }) traces: readonly TraceRunEntry[] = []
  /** The panels and switches this mode offers. */
  @property({ attribute: false }) views: readonly SearchItem[] = []

  @state() private query = ''
  @state() private at = 0
  @state() private index?: SearchIndex

  @query('dialog') dialog!: HTMLDialogElement
  @query('input') input!: HTMLInputElement

  static styles = [...Element.styles, searchStyles, searchSkin]

  toggle(): void {
    if (this.dialog.open) {
      this.dialog.close()
      return
    }
    this.index = new SearchIndex({
      commands: this.commands ?? [],
      requests: this.requests ?? [],
      logs: this.logs ?? [],
      suites: this.suites ?? [],
      groups: this.groups,
      traces: this.traces,
      views: this.views
    })
    this.query = ''
    this.at = 0
    this.dialog.showModal()
  }

  get #results(): SearchGroup[] {
    return this.index?.find(this.query) ?? []
  }

  #pick(item: SearchItem | undefined) {
    if (!item) {
      return
    }
    this.dialog.close()
    openTarget(item.target, this)
  }

  #onKeyDown(event: KeyboardEvent, items: readonly SearchItem[]) {
    // The page's own shortcuts stay out of the box, all but the one that closes it.
    if (!event.metaKey && !event.ctrlKey) {
      event.stopPropagation()
    }
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key]
    if (step && items.length) {
      event.preventDefault()
      this.at = (this.at + step + items.length) % items.length
      void this.#showSelected()
    } else if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault()
      this.#pick(items[this.at])
    }
  }

  async #showSelected() {
    await this.updateComplete
    this.shadowRoot
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest' })
  }

  /** The label with what was typed picked out. */
  #marked(label: string): TemplateResult | string {
    const word = this.query.trim().toLowerCase()
    const at = word ? label.toLowerCase().indexOf(word) : -1
    return at === -1
      ? label
      : html`${label.slice(0, at)}<mark>${label.slice(at, at + word.length)}</mark>${label.slice(at + word.length)}`
  }

  #option(item: SearchItem, index: number): TemplateResult {
    return html`<div
      id="option-${index}"
      role="option"
      aria-selected="${index === this.at}"
      title="${item.label}"
      @pointermove="${() => (this.at = index)}"
      @click="${() => this.#pick(item)}"
    >
      <span class="label ${item.failed ? 'failed' : ''}"
        >${this.#marked(item.label)}</span
      >
      <span class="detail">${item.detail ?? nothing}</span>
    </div>`
  }

  #renderResults(groups: readonly SearchGroup[]): TemplateResult {
    let index = 0
    return html`<div
      id="results"
      class="results"
      role="listbox"
      aria-label="Results"
    >
      ${groups.map(
        ({ kind, items, more }) => html`
          <div role="group" aria-label="${kind}">
            <h3 aria-hidden="true">
              ${kind}${more ? html`<span>${more} more</span>` : nothing}
            </h3>
            ${items.map((item) => this.#option(item, index++))}
          </div>
        `
      )}
      ${
        groups.length
          ? nothing
          : html`<p class="none">
              ${
                (this.traces?.length ?? 0) > 1
                  ? 'Nothing in the open trace matches, nor any trace’s name'
                  : 'Nothing in this run matches'
              }
            </p>`
      }
    </div>`
  }

  render() {
    const groups = this.#results
    const items = groups.flatMap((group) => group.items)
    return html`<dialog
      aria-label="Search this run"
      @keydown="${(event: KeyboardEvent) => this.#onKeyDown(event, items)}"
      @click="${(event: Event) => event.target === this.dialog && this.dialog.close()}"
      @close="${() => (this.index = undefined)}"
    >
      <div class="field">
        <icon-mdi-magnify aria-hidden="true"></icon-mdi-magnify>
        <input
          type="text"
          autofocus
          role="combobox"
          aria-expanded="true"
          aria-controls="results"
          aria-activedescendant="${items.length ? `option-${this.at}` : nothing}"
          aria-label="Search actions, tests, page text, requests and console"
          placeholder="Search actions, tests, page text, requests, console"
          .value="${this.query}"
          @input="${(event: InputEvent) => {
            this.query = (event.target as HTMLInputElement).value
            this.at = 0
          }}"
        />
      </div>
      ${this.#renderResults(groups)}
    </dialog>`
  }
}

declare global {
  interface HTMLElementTagNameMap {
    [COMPONENT]: DevtoolsSearch
  }
}
