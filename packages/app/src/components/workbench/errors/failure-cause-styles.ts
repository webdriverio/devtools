import { css } from 'lit'

export const failureCauseStyles = css`
  :host {
    display: block;
    min-width: 0;
    font-size: 12.5px;
    line-height: 1.5;
  }
  section {
    border-radius: 12px;
    background: var(--raised);
    overflow: hidden;
  }
  .first {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
    padding: 10px 14px 12px;
  }
  h3 {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 11.5px;
    font-weight: 600;
    color: var(--accent);
  }
  .headline {
    font-size: 14px;
    font-weight: 600;
    color: var(--vscode-foreground);
  }
  p,
  li > span {
    overflow-wrap: anywhere;
  }
  .muted,
  h4 {
    color: var(--vscode-descriptionForeground);
  }
  .proof {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    flex: none;
    font-weight: 600;
    color: var(--accent);
    border-radius: 3px;
  }
  .proof:hover {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .proof:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .suggestions {
    display: flex;
    flex-wrap: wrap;
    gap: 2px 10px;
    align-items: baseline;
  }
  .suggestions ul {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .suggestions li {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  code {
    font-family: var(--vscode-editor-font-family);
    font-size: 11.5px;
    padding: 1px 6px;
    border-radius: 4px;
    background: var(--vscode-input-background);
    color: var(--vscode-charts-green);
    overflow-wrap: anywhere;
  }
  .others {
    padding: 8px 14px 10px;
    border-top: 1px solid var(--hairline);
  }
  h4 {
    font-size: 11.5px;
    font-weight: 600;
    margin-bottom: 2px;
  }
  .others li {
    display: flex;
    justify-content: space-between;
    gap: 12px;
  }
`
