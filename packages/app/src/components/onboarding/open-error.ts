import { html, nothing } from 'lit'

/** Why a trace could not be opened, over the one that stays on screen. */
export function openError(error: string | undefined, onDismiss: () => void) {
  if (!error) {
    return nothing
  }
  return html`<div
    role="alert"
    class="absolute top-2 left-1/2 -translate-x-1/2 z-30 flex items-center gap-3 px-3 py-2 rounded border shadow"
    style="background: var(--vscode-editor-background); border-color: var(--vscode-charts-red); color: var(--vscode-charts-red);"
  >
    <span>${error}</span>
    <button aria-label="Dismiss" @click="${onDismiss}">✕</button>
  </div>`
}
