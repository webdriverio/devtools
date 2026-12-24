import { css } from 'lit'

export const shortcutsSkin = css`
  :host .backdrop {
    background: rgb(0 0 0 / 0.4);
  }
  :host .panel {
    border: 0;
    border-radius: 14px;
    background: var(--float);
    box-shadow: var(--lift);
  }
  :host header,
  :host label {
    border-color: var(--hairline);
  }
  :host dl {
    grid-template-columns: 1fr auto;
    gap: 11px 18px;
    padding: 14px 16px 18px;
  }
  :host dt {
    order: 1;
    grid-column: 2;
  }
  :host dl {
    grid-auto-flow: dense;
  }
  :host dd {
    grid-column: 1;
  }
  :host kbd {
    display: inline-block;
    min-width: 12px;
    border: 0;
    border-radius: 6px;
    font: 500 11.5px/18px var(--vscode-font-family);
    background: var(--raised);
    box-shadow: var(--rest);
  }
`
