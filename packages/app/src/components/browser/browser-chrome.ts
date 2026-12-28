import { html, nothing, type TemplateResult } from 'lit'

import '~icons/mdi/world.js'
import '~icons/mdi/lock.js'

/** The browser-frame chrome: traffic-light dots, address bar (with a lock for
 *  https), a slot for the Snapshot/Screencast view toggle and one for a bar
 *  below them. Extracted from the snapshot component so that file stays focused on capture/replay. */
export function renderBrowserChrome(
  displayUrl: string | undefined,
  viewToggle: TemplateResult | typeof nothing,
  below: TemplateResult | typeof nothing = nothing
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
      ${viewToggle}${below}
    </header>
  `
}
