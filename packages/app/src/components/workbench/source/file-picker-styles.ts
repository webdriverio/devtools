import { css } from 'lit'

/** The host and `.picker` stay unpositioned: the list hangs from the panel's edges, not from the name. */
export const filePickerStyles = css`
  :host {
    display: flex;
    min-width: 0;
    font-size: 12.5px;
    color: var(--vscode-foreground);
  }
  .picker {
    display: flex;
    min-width: 0;
  }
  .name {
    display: flex;
    min-width: 0;
    font-weight: 550;
    white-space: pre;
  }
  .cut {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .only {
    display: flex;
    min-width: 0;
    padding: 0 8px;
  }
  .opener {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    height: 28px;
    padding: 0 7px 0 10px;
    border-radius: 7px;
    background: var(--raised);
    box-shadow: inset 0 0 0 1px var(--hairline);
    transition: background-color 0.15s;
  }
  .opener:hover,
  .opener[aria-expanded='true'] {
    background: var(--pressed);
  }
  .opener:focus-visible,
  input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .opener icon-mdi-chevron-down {
    flex: none;
    color: var(--vscode-descriptionForeground);
  }

  .popup {
    position: absolute;
    z-index: 10;
    top: 42px;
    left: 8px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    box-sizing: border-box;
    width: min(360px, calc(100% - 16px));
    max-height: min(430px, calc(100% - 50px));
    padding: 6px;
    border-radius: 11px;
    background: var(--float);
    box-shadow: var(--lift);
  }
  input {
    flex: none;
    height: 30px;
    padding: 0 10px;
    border-radius: 7px;
    background: var(--raised);
    box-shadow: inset 0 0 0 1px var(--hairline);
  }
  input::placeholder {
    color: var(--vscode-descriptionForeground);
  }
  [role='listbox'] {
    min-height: 0;
    overflow-y: auto;
    outline: none;
  }
  [role='option'] {
    display: grid;
    grid-template-columns: 12px auto minmax(40px, 1fr);
    align-items: center;
    column-gap: 9px;
    min-height: 30px;
    padding: 0 9px 0 8px;
    border-radius: 7px;
    cursor: pointer;
  }
  .at {
    background: var(--pressed);
  }
  .step {
    padding-block: 6px;
    line-height: 17px;
  }
  .step:not(:last-child) {
    margin-bottom: 13px;
  }
  .step:not(:last-child)::after {
    content: '';
    grid-column: 1 / -1;
    height: 1px;
    margin: 12px 0 -13px;
    background: var(--hairline);
  }
  .mark {
    display: flex;
    justify-content: center;
    font-size: 12px;
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--vscode-charts-green);
  }
  .dot.failed {
    background: var(--vscode-charts-red);
  }
  .base,
  .folder,
  .command {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .step .base {
    font-weight: 550;
  }
  .folder {
    text-align: right;
    font-size: 12px;
    color: var(--vscode-descriptionForeground);
  }
  .command {
    grid-column: 2 / -1;
    font: 11.5px / 16px var(--vscode-editor-font-family);
    color: var(--vscode-charts-green);
  }
  .command.failed {
    color: var(--vscode-charts-red);
  }
  p {
    padding: 4px 9px 8px;
    color: var(--vscode-descriptionForeground);
  }
`
