import type { CommandLog } from '@wdio/devtools-shared'
import { html, type TemplateResult } from 'lit'

import {
  commandCategory,
  commandIcon,
  type ActionCategory
} from './category.js'
import { ICON_CLASS } from './item.js'
import '~icons/mdi/arrow-top-right.js'
import '~icons/mdi/refresh.js'
import '~icons/mdi/target.js'
import '~icons/mdi/keyboard-outline.js'
import '~icons/mdi/cursor-default-click-outline.js'
import '~icons/mdi/check-circle-outline.js'
import '~icons/mdi/close-circle-outline.js'
import '~icons/mdi/text.js'
import '~icons/mdi/code-tags.js'

const CATEGORY_COLOR: Record<ActionCategory, string> = {
  navigation: 'text-chartsBlue',
  input: 'text-chartsPurple',
  assertion: 'text-chartsGreen',
  query: 'text-chartsYellow',
  other: ''
}

const ASSERTION = /^(assert|expect|verify)\./i

/** The icon of what a command does, coloured by its kind, or red once it failed. */
export function actionIcon(
  { command, title }: CommandLog,
  failed: boolean
): TemplateResult {
  // A trace names an assertion by its method alone, and says it is one in its title.
  const name = title && ASSERTION.test(title) ? `expect.${command}` : command
  const cls = `${ICON_CLASS} ${
    failed ? 'text-chartsRed' : CATEGORY_COLOR[commandCategory(name)]
  }`
  // Told by its shape too, not by red alone.
  if (failed) {
    return html`<icon-mdi-close-circle-outline
      class="${cls}"
      role="img"
      aria-label="Failed"
    ></icon-mdi-close-circle-outline>`
  }
  switch (commandIcon(name)) {
    case 'navigate':
      return html`<icon-mdi-arrow-top-right
        class="${cls}"
      ></icon-mdi-arrow-top-right>`
    case 'reload':
      return html`<icon-mdi-refresh class="${cls}"></icon-mdi-refresh>`
    case 'select':
      return html`<icon-mdi-target class="${cls}"></icon-mdi-target>`
    case 'type':
      return html`<icon-mdi-keyboard-outline
        class="${cls}"
      ></icon-mdi-keyboard-outline>`
    case 'click':
      return html`<icon-mdi-cursor-default-click-outline
        class="${cls}"
      ></icon-mdi-cursor-default-click-outline>`
    case 'assert':
      return html`<icon-mdi-check-circle-outline
        class="${cls}"
      ></icon-mdi-check-circle-outline>`
    case 'read':
      return html`<icon-mdi-text class="${cls}"></icon-mdi-text>`
    default:
      return html`<icon-mdi-code-tags class="${cls}"></icon-mdi-code-tags>`
  }
}
