import { css } from 'lit'

/** The top bar lies on the ground: a quiet search in its middle, one neutral switch at its end. */
export const headerSkin = css`
  :host {
    height: var(--header-height);
    gap: 9px;
  }
  :host icon-custom-logo {
    width: 24px;
    height: 24px;
    margin-left: 14px;
    border-radius: 7px;
  }
  :host h1 {
    font-size: 13.5px;
    font-weight: 600;
    letter-spacing: -0.012em;
  }
  :host .layouts {
    margin-right: 4px;
    border-radius: 9px;
    box-shadow: inset 0 0 0 1px var(--hairline);
  }
  :host .layouts button {
    height: 28px;
    padding: 0 12px;
    border-radius: 7px;
    font-weight: 450;
  }
  :host .layouts button[aria-pressed='true'] {
    color: var(--vscode-foreground);
    background: var(--float);
    box-shadow:
      inset 0 -2px 0 var(--accent),
      var(--rest);
  }
  :host nav > button {
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    padding: 0;
    border-radius: 8px;
    font-size: 16px;
    color: var(--vscode-descriptionForeground);
    transition:
      background-color 0.15s,
      color 0.15s;
  }
  :host nav > button:hover {
    color: var(--vscode-foreground);
    background: var(--hover);
  }
  :host wdio-devtools-progress-button {
    --button-hover: var(--hover);
    --button-radius: 8px;
    font-size: 16px;
    color: var(--vscode-descriptionForeground);
  }
`
