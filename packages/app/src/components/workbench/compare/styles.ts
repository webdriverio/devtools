import { css } from 'lit'

/** Component styles for `<wdio-devtools-compare>`. Pulled out of compare.ts
 *  so the main component file stays focused on data and render logic. */
export const compareStyles = css`
  :host {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
    min-height: 0;
    overflow: hidden;
    /* Needed so popout mode (where Compare sits directly under body) is themed. */
    background-color: var(--vscode-editor-background, #1e1e1e);
    color: var(--vscode-foreground, #cccccc);
  }

  /* ── Toolbar ── */
  /* One row, always. Wrapping dropped the actions onto a second line at ordinary
     panel widths, which read as two unrelated toolbars. The pills shrink and
     ellipsize instead, and the controls keep their size so they stay clickable. */
  .topbar {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: nowrap;
    padding: 10px 14px;
    border-bottom: 1px solid var(--vscode-panel-border);
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    /* Shrinkable, so a long baseline label narrows rather than pushing the
       controls out of the row. */
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 11.5px;
    padding: 4px 11px;
    border-radius: 999px;
    background: var(--vscode-editorWidget-background);
    color: var(--vscode-descriptionForeground);
    border: 1px solid var(--vscode-panel-border);
  }
  .pill .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    flex: none;
    background: var(--vscode-editorLineNumber-foreground);
  }
  .pill.passed .dot {
    background: var(--vscode-charts-green);
  }
  .pill.failed {
    color: var(--vscode-charts-red);
    border-color: color-mix(in srgb, var(--vscode-charts-red) 35%, transparent);
  }
  .pill.failed .dot {
    background: var(--vscode-charts-red);
  }
  .swap-ico {
    color: var(--vscode-editorLineNumber-foreground);
  }
  .scope {
    font-size: 11px;
    color: var(--vscode-editorLineNumber-foreground);
    white-space: nowrap;
  }
  .actions-group {
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 8px;
    /* Never shrink or wrap: these are the row's controls. */
    flex: 0 0 auto;
    white-space: nowrap;
  }
  .toggle-label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
    font-size: 11.5px;
    color: var(--vscode-descriptionForeground);
  }
  button.action {
    background: var(--vscode-editorWidget-background);
    border: 1px solid var(--vscode-panel-border);
    color: var(--vscode-descriptionForeground);
    font-size: 11.5px;
    padding: 5px 12px;
    border-radius: 7px;
    cursor: pointer;
    font-family: inherit;
  }
  button.action:hover {
    color: var(--vscode-foreground);
    background: var(--vscode-list-hoverBackground);
  }
  button.action.icon-only {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 5px 8px;
  }
  button.action.icon-only svg {
    width: 1em;
    height: 1em;
  }
  /* The rerun that produced the latest run. */
  button.action.rerun.active {
    background: var(--vscode-button-background);
    border-color: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
  }
  button.action.rerun.active:hover {
    background: var(--vscode-button-hoverBackground);
    color: var(--vscode-button-foreground);
  }

  /* ── Rerun bar: what the latest run met, and the reruns against this baseline ── */
  .rerun-bar {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 14px;
    border-bottom: 1px solid var(--vscode-panel-border);
  }
  .rerun-label {
    font-size: 11px;
    color: var(--vscode-editorLineNumber-foreground);
    white-space: nowrap;
  }
  .network-badge {
    font-size: 11px;
    font-weight: 600;
    padding: 2px 9px;
    border-radius: 999px;
    white-space: nowrap;
    color: var(--vscode-descriptionForeground);
    border: 1px solid var(--vscode-panel-border);
  }
  .network-badge.replayed {
    color: var(--vscode-charts-blue);
    border-color: color-mix(
      in srgb,
      var(--vscode-charts-blue) 45%,
      transparent
    );
    background: color-mix(in srgb, var(--vscode-charts-blue) 12%, transparent);
  }
  .rerun-actions {
    display: flex;
    gap: 8px;
    flex: 0 0 auto;
    white-space: nowrap;
  }
  .rerun-verdict {
    flex: 0 0 auto;
    padding: 6px 14px;
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
    border-bottom: 1px solid var(--vscode-panel-border);
  }

  /* ── Error banner ── */
  /* Capped so a long assertion message cannot take the steps' height; it scrolls in its own box. */
  .error-banner {
    flex: none;
    max-height: 40%;
    overflow: auto;
    margin: 12px 14px 0;
    padding: 10px 14px;
    border-radius: 10px;
    background: color-mix(in srgb, var(--vscode-charts-red) 9%, transparent);
    border: 1px solid
      color-mix(in srgb, var(--vscode-charts-red) 25%, transparent);
  }
  .error-banner-title {
    font-size: 10px;
    letter-spacing: 0.6px;
    text-transform: uppercase;
    font-weight: 700;
    color: var(--vscode-charts-red);
    margin-bottom: 5px;
  }
  /* Pre-wrap only on the message body so template indentation doesn't render. */
  .error-banner-message {
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 12px;
    color: var(--vscode-foreground);
    white-space: pre-wrap;
    word-break: break-word;
    margin: 0;
  }

  /* ── Diff body ── */
  /* Header sits OUTSIDE the scroll container so rows can't scroll above it. */
  .cmp-colhead {
    flex: none;
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
    padding: 10px 14px 8px;
    background: var(--vscode-editor-background);
    border-bottom: 1px solid var(--vscode-panel-border);
  }
  .cmp-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow: auto;
    padding: 12px 14px;
  }
  .col-header {
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.4px;
    color: var(--vscode-foreground);
  }
  .cmp-rows {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .step-row {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
  }
  .step-cell {
    display: flex;
    align-items: center;
    gap: 9px;
    padding: 8px 12px;
    border-radius: 8px;
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 12.5px;
    color: var(--vscode-foreground);
    background: var(--vscode-editorWidget-background);
    border: 1px solid var(--vscode-panel-border);
    cursor: pointer;
  }
  .step-cell code {
    font-family: inherit;
  }
  .step-cell:hover {
    background: var(--vscode-list-hoverBackground);
  }
  .step-cell.divergent {
    background: color-mix(in srgb, var(--vscode-charts-red) 9%, transparent);
    border-color: color-mix(in srgb, var(--vscode-charts-red) 30%, transparent);
    box-shadow: inset 3px 0 0 var(--vscode-charts-red);
  }
  .step-cell.divergent.first {
    background: color-mix(in srgb, var(--vscode-charts-red) 16%, transparent);
  }
  .step-cell.expanded {
    outline: 1px solid var(--accent);
  }
  .step-cell.missing {
    justify-content: center;
    color: var(--vscode-editorLineNumber-foreground);
    background: transparent;
    border-style: dashed;
    cursor: default;
    font-style: italic;
  }

  /* ── Per-cell status markers ── */
  /* Only the first marker pushes the group to the right edge; any following
     marker (e.g. the ✓ after an "only here" tag) sits adjacent, so the ✓
     stays in the same right-edge column across rows. */
  .marker {
    margin-left: 8px;
    font-family: var(--vscode-font-family, sans-serif);
    font-size: 10px;
    padding: 1px 7px;
    border-radius: 5px;
  }
  .step-cell .marker:first-of-type {
    margin-left: auto;
  }
  .marker.ok {
    padding: 0;
    background: transparent;
    font-size: 12px;
    color: var(--vscode-charts-green);
  }
  .marker.command,
  .marker.error {
    color: var(--vscode-charts-red);
    background: color-mix(in srgb, var(--vscode-charts-red) 16%, transparent);
  }
  .marker.info {
    color: var(--vscode-charts-yellow);
    background: color-mix(
      in srgb,
      var(--vscode-charts-yellow) 16%,
      transparent
    );
  }

  /* ── Expanded row detail ── */
  .detail-panel {
    grid-column: 1 / -1;
    margin-top: 4px;
    padding: 10px 12px;
    border-radius: 8px;
    background: var(--vscode-editorWidget-background);
    border: 1px solid var(--vscode-panel-border);
  }
  .detail-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 14px;
  }
  .detail-block {
    font-size: 12px;
  }
  .detail-block h4 {
    font-size: 10px;
    letter-spacing: 0.6px;
    text-transform: uppercase;
    font-weight: 700;
    margin: 0 0 6px;
    color: var(--vscode-editorLineNumber-foreground);
  }
  .detail-block pre {
    margin: 0;
    padding: 8px 10px;
    border-radius: 6px;
    font-size: 11px;
    white-space: pre-wrap;
    word-break: break-word;
    color: var(--vscode-descriptionForeground);
    background: var(--vscode-editor-background);
    border: 1px solid var(--vscode-panel-border);
  }

  /* ── Network differences ── */
  .net-section {
    margin-top: 18px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .net-head {
    display: flex;
    align-items: baseline;
    gap: 10px;
    padding-bottom: 6px;
    border-bottom: 1px solid var(--vscode-panel-border);
  }
  .net-title {
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.4px;
    color: var(--vscode-foreground);
  }
  .net-summary {
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
  }
  .net-row {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 4px 12px;
  }
  .net-key {
    grid-column: 1 / -1;
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    padding: 0;
    border: none;
    background: none;
    color: inherit;
    text-align: left;
    cursor: pointer;
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 12px;
  }
  .net-key:hover code {
    color: var(--vscode-textLink-foreground);
  }
  .net-host {
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
  }
  .net-row.carries .net-cell {
    border-color: var(--vscode-errorForeground);
  }
  .net-bodies {
    grid-column: 1 / -1;
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
  }
  .net-body {
    margin: 0;
    max-height: 320px;
    overflow: auto;
    padding: 8px 12px;
    border-radius: 8px;
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 11px;
    white-space: pre-wrap;
    word-break: break-all;
    background: var(--vscode-editor-background);
    border: 1px solid var(--vscode-panel-border);
  }
  .net-body.empty {
    font-style: italic;
    color: var(--vscode-descriptionForeground);
  }
  .net-line {
    display: block;
  }
  .net-line.changed {
    background: var(
      --vscode-diffEditor-removedTextBackground,
      rgba(255, 0, 0, 0.15)
    );
  }
  .net-line.carries {
    outline: 1px solid var(--vscode-errorForeground);
  }
  .net-line.more {
    font-style: italic;
    color: var(--vscode-descriptionForeground);
  }
  .net-third-party {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .net-third-party summary {
    display: flex;
    align-items: baseline;
    gap: 10px;
    padding: 8px 0 6px;
    cursor: pointer;
    border-bottom: 1px solid var(--vscode-panel-border);
  }
  .net-third-party[open] {
    gap: 6px;
  }
  .net-key code {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .net-key .marker {
    margin-left: 0;
  }
  .net-occurrence {
    font-size: 10px;
    color: var(--vscode-descriptionForeground);
  }
  .net-cell {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 6px 12px;
    border-radius: 8px;
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 12px;
    background: var(--vscode-editorWidget-background);
    border: 1px solid var(--vscode-panel-border);
  }
  .net-answer-rank {
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
  }
  .net-answer-rank.moved {
    color: var(--vscode-errorForeground);
  }
  .net-cell.missing {
    justify-content: center;
    font-style: italic;
    color: var(--vscode-editorLineNumber-foreground);
    background: transparent;
    border-style: dashed;
  }
  .net-status {
    font-weight: 700;
  }
  .net-cell .marker.replayed {
    margin-left: 0;
    color: var(--vscode-charts-blue);
    background: color-mix(in srgb, var(--vscode-charts-blue) 16%, transparent);
  }
  .net-position {
    color: var(--vscode-descriptionForeground);
  }
  .net-position.link {
    padding: 0;
    border: none;
    background: none;
    font: inherit;
    cursor: pointer;
    text-decoration: underline dotted;
  }
  .net-position.link:hover {
    color: var(--vscode-textLink-foreground);
  }

  .empty-state {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 1rem;
    text-align: center;
    font-size: 0.9em;
    color: var(--vscode-descriptionForeground, #888);
  }
`
