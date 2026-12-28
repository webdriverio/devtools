import { css } from 'lit'

export const consoleSkin = css`
  :host {
    min-width: 0;
    container-type: inline-size;
  }
  :host .log-entry {
    grid-template-columns: 42px 14px auto 1fr;
    gap: 8px;
    padding: 6px 14px;
    border-bottom-color: var(--hairline);
  }
  :host .log-entry:hover {
    background-color: var(--hover);
  }
  :host .log-badge {
    font-size: 10px;
    font-weight: 500;
    letter-spacing: 0;
  }
  :host .b-runner {
    background: color-mix(in srgb, var(--accent) 8%, transparent);
  }
  :host .log-time {
    color: var(--vscode-disabledForeground);
  }
  @container (width < 480px) {
    :host .console-header {
      flex-wrap: wrap;
    }
    :host :is(.search-input, .filter-tabs) {
      flex: 1 1 100%;
      max-width: none;
    }
    :host .filter-tab {
      flex: 1;
    }
    :host .log-entry {
      grid-template-columns: 42px 14px minmax(0, 1fr);
    }
    :host .log-message {
      grid-column: 1 / -1;
    }
  }
`

/** Beside the page there is room for a name and a time; the rest of the table comes back with the width. */
export const networkSkin = css`
  :host .wf-track:not(:has(.wf-bar)) {
    background: none;
  }
  :host {
    container-type: inline-size;
    background: var(--sheet);
  }
  :host .requests-header {
    font-size: 11.5px;
    font-weight: 500;
    letter-spacing: 0;
    text-transform: none;
    background: var(--sheet);
  }
  :host .req-name {
    font: 450 12.5px var(--vscode-font-family);
  }
  :host .req-name .type-dot {
    border-radius: 50%;
    width: 7px;
    height: 7px;
  }
  :host .request-row:hover {
    background: var(--hover);
  }
  :host .request-row.selected {
    background: var(--pressed);
    box-shadow: none;
  }
  :host .wf-bar {
    --wf-color: var(--vscode-charts-blue);
  }
  :host .wf-bar.kind-error {
    --wf-color: var(--vscode-charts-red);
  }
  :host .detail-title {
    font-size: 12px;
    font-weight: 500;
    letter-spacing: 0;
    text-transform: none;
  }
  @container (width < 640px) {
    :host .network-header {
      flex-wrap: wrap;
      gap: 8px;
      padding: 12px 12px 8px;
    }
    :host .search-input {
      flex: 1 1 60%;
      max-width: none;
    }
    :host .filter-tabs {
      order: 1;
      flex: 1 1 100%;
      min-width: 0;
      overflow: auto hidden;
      scrollbar-width: none;
    }
    :host .filter-tab {
      flex: 1;
      padding-inline: 6px;
    }
    :host .grid {
      grid-template-columns: minmax(0, 1fr) 44px 44px 50px;
      gap: 10px;
      min-width: 0;
    }
    :host .grid > :is(:nth-child(2), :nth-child(4), :nth-child(7)) {
      display: none;
    }
    :host .network-content {
      flex-direction: column;
    }
    :host .request-detail {
      flex: 1.6;
      min-width: 0;
      border-left: 0;
      border-top: 1px solid var(--hairline);
    }
  }
`

/** The boxes, switches and cards several panels share. */
export const toolbarSkin = css`
  :host .search-input {
    height: 30px;
    padding: 0 10px;
    border: 0;
    border-radius: 7px;
    background: var(--raised);
    box-shadow: inset 0 0 0 1px var(--hairline);
  }
  :host .search-input:focus {
    box-shadow: 0 0 0 2px var(--accent);
  }
  :host .filter-tabs {
    border: 0;
    background: var(--raised);
    box-shadow: inset 0 0 0 1px var(--hairline);
  }
  :host .filter-tabs::before {
    background: var(--float);
    box-shadow: var(--rest);
  }
  :host .filter-tab {
    height: 26px;
    font-size: 11.5px;
    font-weight: 500;
  }
  :host .filter-tab.active {
    color: var(--vscode-foreground);
  }
  :host .kv-card {
    border: 0;
    background: none;
    box-shadow: inset 0 0 0 1px var(--hairline);
  }
`

/** Two runs side by side: what is the same goes quiet, so what differs is seen first. */
export const compareSkin = css`
  :host {
    container-type: inline-size;
  }
  :host .topbar,
  :host .rerun-bar {
    padding: 10px 16px;
    border-bottom-color: var(--hairline);
  }
  :host .topbar {
    flex-wrap: wrap;
    row-gap: 8px;
  }
  :host .pill {
    flex: none;
    font-family: var(--vscode-font-family);
    font-size: 12px;
    padding: 4px 10px;
    border: 0;
    background: var(--raised);
    box-shadow: inset 0 0 0 1px var(--hairline);
    font-variant-numeric: tabular-nums;
  }
  :host .pill.failed {
    background: color-mix(in srgb, var(--vscode-charts-red) 9%, transparent);
    box-shadow: inset 0 0 0 1px
      color-mix(in srgb, var(--vscode-charts-red) 22%, transparent);
  }
  :host :is(.scope, .rerun-label, .toggle-label) {
    font-size: 12px;
    color: var(--vscode-descriptionForeground);
  }
  :host .toggle-label input {
    accent-color: var(--accent);
  }
  :host button.action {
    min-height: 28px;
    padding: 0 11px;
    border: 0;
    border-radius: 7px;
    font-size: 12px;
    font-weight: 500;
    color: var(--vscode-foreground);
    background: var(--float);
    box-shadow: var(--rest);
    transition:
      background 140ms ease-out,
      transform 140ms ease-out;
  }
  :host button.action:hover {
    background: linear-gradient(var(--hover), var(--hover)), var(--float);
  }
  :host button.action:active {
    transform: scale(0.97);
  }
  :host button.action.icon-only {
    width: 28px;
    padding: 0;
  }
  :host button.action.rerun.active {
    color: var(--main-foreground);
    background: var(--main);
    box-shadow: none;
  }
  :host button.action.rerun.active:hover {
    background: var(--main-hover);
  }
  :host .rerun-verdict {
    padding: 10px 16px;
    font-size: 12.5px;
    line-height: 1.5;
    color: var(--vscode-foreground);
    border-bottom-color: var(--hairline);
  }
  :host .error-banner {
    margin: 14px 16px 0;
    padding: 12px 14px;
    border: 0;
    background: linear-gradient(
      color-mix(in srgb, var(--vscode-charts-red) 9%, transparent),
      color-mix(in srgb, var(--vscode-charts-red) 3%, transparent)
    );
    box-shadow: inset 0 0 0 1px
      color-mix(in srgb, var(--vscode-charts-red) 20%, transparent);
  }
  :host .error-banner-title,
  :host .detail-block h4 {
    font-size: 12px;
    font-weight: 500;
    letter-spacing: 0;
    text-transform: none;
  }
  :host .cmp-colhead {
    padding: 14px 16px 6px;
    border-bottom: 0;
  }
  :host .cmp-body {
    padding: 4px 16px 24px;
  }
  :host .col-header,
  :host .net-title {
    font-size: 13px;
    font-weight: 600;
    letter-spacing: -0.006em;
  }
  :host .cmp-rows {
    gap: 2px;
  }
  :host :is(.step-cell, .net-cell) {
    min-height: 32px;
    padding: 4px 10px;
    border-color: transparent;
    border-radius: 7px;
    font-size: 12px;
    background: var(--raised);
    transition: background 140ms ease-out;
  }
  :host .step-cell:not(.missing):hover {
    background: var(--pressed);
  }
  :host :is(.step-cell, .net-cell).missing {
    font-family: var(--vscode-font-family);
    font-style: normal;
    background: none;
    border-color: var(--hairline);
  }
  :host .step-cell.divergent {
    background: color-mix(in srgb, var(--vscode-charts-red) 8%, transparent);
    box-shadow: inset 0 0 0 1px
      color-mix(in srgb, var(--vscode-charts-red) 22%, transparent);
  }
  :host .step-cell.divergent.first {
    background: color-mix(in srgb, var(--vscode-charts-red) 15%, transparent);
  }
  :host .marker:not(.ok) {
    font-size: 11px;
    border-radius: 999px;
    padding: 1px 8px;
  }
  :host :is(.detail-panel, .detail-block pre, .net-body) {
    border: 0;
    background: var(--raised);
    box-shadow: inset 0 0 0 1px var(--hairline);
  }
  :host .net-section {
    margin-top: 26px;
  }
  :host .net-head,
  :host .net-third-party summary {
    border-bottom: 0;
  }
  :host .net-summary {
    font-size: 12px;
  }
  :host .net-row {
    padding: 6px 0;
  }
  :host .net-status {
    font-weight: 600;
  }
  /* Two columns of a narrow panel hold a command's name and little else. */
  @container (max-width: 560px) {
    :host .step-row {
      gap: 6px;
    }
    :host .cmp-colhead {
      gap: 6px;
    }
  }
`
