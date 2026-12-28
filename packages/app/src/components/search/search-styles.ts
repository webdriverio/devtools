import { css } from 'lit'

export const searchStyles = css`
  dialog {
    width: min(680px, 92vw);
    max-height: min(560px, 76vh);
    margin: 9vh auto auto;
    padding: 0;
    overflow: hidden;
    border: 1px solid var(--vscode-panel-border);
    border-radius: 12px;
    color: var(--vscode-foreground);
    background: var(--vscode-editor-background);
    box-shadow: 0 24px 60px -20px #000;
  }
  dialog[open] {
    display: flex;
    flex-direction: column;
  }
  dialog::backdrop {
    background: rgba(0, 0, 0, 0.45);
    animation: search-backdrop 160ms ease-out;
  }
  /* Starts as the header's search box, which is centred over it. */
  dialog[open] {
    animation: search-expand 240ms var(--ease-out);
  }
  @keyframes search-expand {
    from {
      transform: translateY(calc(5px - 9vh));
      clip-path: inset(0 25% calc(100% - 30px) round 7px);
      opacity: 0.4;
    }
    to {
      transform: none;
      clip-path: inset(0 round 12px);
      opacity: 1;
    }
  }
  @keyframes search-backdrop {
    from {
      background: transparent;
    }
  }
  .field {
    display: flex;
    flex: none;
    align-items: center;
    gap: 10px;
    padding: 0 16px;
    border-bottom: 1px solid var(--vscode-panel-border);
    color: var(--vscode-descriptionForeground);
  }
  input {
    flex: 1;
    min-width: 0;
    padding: 14px 0;
    border: 0;
    outline: 0;
    font: inherit;
    font-size: 15px;
    color: var(--vscode-foreground);
    background: none;
  }
  input::placeholder {
    color: var(--vscode-descriptionForeground);
  }
  .results {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 6px;
    scroll-padding: 34px 0 8px;
  }
  h3 {
    position: sticky;
    top: -6px;
    padding: 9px 10px 5px;
    font-size: 11.5px;
    font-weight: 600;
    color: var(--vscode-descriptionForeground);
    background: var(--vscode-editor-background);
  }
  [role='option'] {
    display: flex;
    align-items: baseline;
    gap: 12px;
    padding: 6px 10px;
    border-radius: 7px;
    font-size: 13px;
    cursor: pointer;
  }
  [role='option'][aria-selected='true'] {
    background: color-mix(in srgb, var(--accent) 18%, transparent);
  }
  .label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 40%;
  }
  .more {
    color: var(--vscode-descriptionForeground);
  }
  .label.failed {
    color: var(--vscode-charts-red);
  }
  mark {
    font-weight: 700;
    color: inherit;
    background: none;
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .detail {
    flex: 1;
    overflow: hidden;
    text-align: right;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 11.5px;
    color: var(--vscode-descriptionForeground);
  }
  .none {
    padding: 26px 10px;
    text-align: center;
    color: var(--vscode-descriptionForeground);
  }
`
