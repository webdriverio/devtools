import { Element } from '@core/element'
import { html, nothing, type TemplateResult } from 'lit'
import { customElement, property } from 'lit/decorators.js'
import {
  clueHeading,
  FAILURE_CLUE,
  namesACause,
  type FailureClue
} from '@wdio/devtools-shared'

import {
  OPEN_DOCK_TAB_EVENT,
  REVEAL_LOG_EVENT,
  SELECT_REQUEST_EVENT
} from '../../../controller/constants.js'
import '../../copy-button.js'
import { failureCauseStyles } from './failure-cause-styles.js'

import '~icons/mdi/lightbulb-on-outline.js'
import '~icons/mdi/arrow-right.js'
import { causeSkin } from '../../studio/skins/panels.js'

const COMPONENT = 'wdio-devtools-failure-cause'

function openTab(label: string, event: string, detail: unknown): void {
  window.dispatchEvent(
    new CustomEvent(OPEN_DOCK_TAB_EVENT, { detail: { label } })
  )
  window.dispatchEvent(new CustomEvent(event, { detail }))
}

/** Why a row failed, by the evidence recorded around it: the strongest clue in full, then the rest, each linking to its proof. */
@customElement(COMPONENT)
export class DevtoolsFailureCause extends Element {
  @property({ attribute: false })
  clues: readonly FailureClue[] = []

  /** Shows a suggested locator on the page the action failed on; absent when no page was recorded. */
  @property({ attribute: false })
  tryLocator?: (selector: string) => void

  static styles = [...Element.styles, failureCauseStyles, causeSkin]

  #proofLink(clue: FailureClue): TemplateResult | typeof nothing {
    const link = (label: string, open: () => void) =>
      html`<button class="proof" @click="${open}">
        ${label}<icon-mdi-arrow-right aria-hidden="true"></icon-mdi-arrow-right>
      </button>`
    if (clue.requestId) {
      return link('Open request', () =>
        openTab('Network', SELECT_REQUEST_EVENT, clue.requestId)
      )
    }
    return clue.kind === FAILURE_CLUE.PAGE_ERROR
      ? link('Show in console', () =>
          openTab('Console', REVEAL_LOG_EVENT, clue.loggedAt)
        )
      : nothing
  }

  #showOnPage(selector: string, label = 'Show on page') {
    return this.tryLocator
      ? html`<button
          class="proof"
          @click="${() => this.tryLocator?.(selector)}"
        >
          ${label}
        </button>`
      : nothing
  }

  #suggestions(clue: FailureClue): TemplateResult | typeof nothing {
    if (!clue.suggestions?.length) {
      return nothing
    }
    return html`<div class="suggestions">
      <span class="muted">On the page instead:</span>
      <ul>
        ${clue.suggestions.map(
          ({ label, selector }) =>
            html`<li>
              <span>${label}</span>
              <code>${selector}</code>
              <wdio-devtools-copy-button
                .text="${selector}"
                label="Copy locator ${selector}"
              ></wdio-devtools-copy-button>
              ${this.#showOnPage(selector)}
            </li>`
        )}
      </ul>
    </div>`
  }

  #renderFirst(clue: FailureClue): TemplateResult {
    return html`<div class="first">
      <h3>
        <icon-mdi-lightbulb-on-outline
          aria-hidden="true"
        ></icon-mdi-lightbulb-on-outline>
        ${clueHeading(clue.kind, namesACause(clue))}
      </h3>
      <p class="headline">${clue.headline}</p>
      ${clue.detail ? html`<p class="muted">${clue.detail}</p>` : nothing}
      ${clue.advice ? html`<p>${clue.advice}</p>` : nothing}
      ${clue.matched ? this.#showOnPage(clue.matched, 'Show them on the page') : nothing}
      ${this.#suggestions(clue)} ${this.#proofLink(clue)}
    </div>`
  }

  render() {
    const [first, ...others] = this.clues
    if (!first) {
      return nothing
    }
    return html`<section aria-label="Why it failed">
      ${this.#renderFirst(first)}
      ${
        others.length
          ? html`<div class="others">
              <h4>Also recorded</h4>
              <ul>
                ${others.map(
                  (clue) =>
                    html`<li>
                      <span>${clue.headline}</span>${this.#proofLink(clue)}
                    </li>`
                )}
              </ul>
            </div>`
          : nothing
      }
    </section>`
  }
}

declare global {
  interface HTMLElementTagNameMap {
    [COMPONENT]: DevtoolsFailureCause
  }
}
