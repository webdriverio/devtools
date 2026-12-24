import { css } from 'lit'

/** The palette after Raycast's: one large line to type on, and one lit row. */
export const searchSkin = css`
  :host dialog {
    border: 0;
    border-radius: 14px;
    background: color-mix(in srgb, var(--float) 86%, transparent);
    backdrop-filter: blur(28px) saturate(1.6);
    box-shadow: var(--lift);
  }
  :host dialog::backdrop {
    background: rgb(0 0 0 / 0.32);
  }
  :host .field {
    border-color: var(--hairline);
  }
  :host input {
    padding: 17px 0;
    font-size: 16px;
    letter-spacing: -0.01em;
  }
  :host .results {
    padding: 8px;
  }
  :host h3 {
    position: static;
    font-weight: 500;
    background: none;
  }
  :host [role='option'] {
    align-items: center;
    min-height: 36px;
    padding: 0 10px;
    border-radius: 8px;
  }
  :host [role='option'][aria-selected='true'] {
    background: var(--hover);
    box-shadow: inset 2px 0 0 var(--accent);
  }
`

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
