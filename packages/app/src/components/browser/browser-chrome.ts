import type { nothing } from 'lit'
import { html, type TemplateResult } from 'lit'

import '~icons/mdi/world.js'
import '~icons/mdi/lock.js'

/** The browser-frame chrome: traffic-light dots, address bar (with a lock for
 *  https), and a slot for the Snapshot/Screencast view toggle. Extracted from
 *  the snapshot component so that file stays focused on capture/replay. */
export function renderBrowserChrome(
  displayUrl: string | undefined,
  viewToggle: TemplateResult | typeof nothing
): TemplateResult {
  return html`
    <header class="flex flex-wrap items-center">
      <div class="frame-dot"></div>
      <div class="frame-dot"></div>
      <div class="frame-dot"></div>
      <div class="address">
        ${
          displayUrl?.startsWith('https')
            ? html`<icon-mdi-lock class="text-chartsGreen"></icon-mdi-lock>`
            : html`<icon-mdi-world></icon-mdi-world>`
        }
        <span class="truncate">${displayUrl}</span>
      </div>
      ${viewToggle}
    </header>
  `
}
