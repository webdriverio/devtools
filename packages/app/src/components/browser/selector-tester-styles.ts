import { css } from 'lit'

export const selectorTesterStyles = css`
  :host {
    display: block;
    flex: 1 0 100%;
    min-width: 0;
  }
  form {
    display: flex;
    padding: 2px 4px 10px;
    align-items: center;
    gap: 8px;
  }
  input {
    flex: 1;
    min-width: 0;
    height: 28px;
    padding: 0 10px;
    border-radius: 6px;
    border: 1px solid var(--vscode-panel-border);
    background: var(--vscode-input-background);
    color: var(--vscode-input-foreground);
    font-family: var(--vscode-editor-font-family);
    font-size: 12px;
  }
  input:focus-visible,
  button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  output {
    flex: none;
    max-width: 45%;
    font-size: 12px;
    color: var(--vscode-descriptionForeground);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  output.one {
    color: var(--vscode-charts-green);
  }
  output.none {
    color: var(--vscode-charts-red);
  }
  button {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    flex: none;
    height: 26px;
    padding: 0 8px;
    border-radius: 6px;
    font-size: 12px;
    color: var(--vscode-descriptionForeground);
  }
  button:hover {
    color: var(--vscode-foreground);
    background: var(--vscode-toolbar-hoverBackground);
  }
`
