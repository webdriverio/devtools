import { css } from 'lit'

/** The page in a window of its own, lifted off the stage. */
export const pageSkin = css`
  :host {
    padding: 0 !important;
  }
  :host section:not(.on-phone) {
    border-radius: 11px;
    background: var(--float);
    box-shadow: var(--lift);
  }
  :host section:not(.on-phone) header {
    min-height: 40px;
    padding: 0 6px 0 14px;
    border-bottom: 1px solid var(--hairline);
  }
  :host .frame-dot {
    width: 10px;
    height: 10px;
    margin-right: -1px;
  }
  :host section:not(.on-phone) .address {
    border-radius: 7px;
    font-size: 12px;
    background: var(--raised);
  }
  :host .page-tool {
    border-radius: 7px;
  }
  :host .page-tool:hover {
    background: var(--hover);
  }
  :host .page-tool[aria-pressed='true'] {
    background: var(--accent);
  }
  :host .view-toggle {
    border-radius: 8px;
    box-shadow: inset 0 0 0 1px var(--hairline);
  }
  :host .view-toggle button {
    border-radius: 6px;
    font-weight: 500;
  }
  :host .view-toggle button.active,
  :host .view-toggle button.active:hover {
    color: var(--vscode-foreground);
    background: var(--float);
    box-shadow: var(--rest);
  }
`

export const recordingSkin = css`
  :host .scrubber {
    border-color: var(--hairline);
    border-radius: 0;
  }
  :host .scrub-play {
    color: var(--main-foreground);
    background: var(--main);
  }
  :host .scrub-play:hover {
    background: var(--main-hover);
  }
  :host .scrub-time {
    font-family: var(--vscode-editor-font-family);
  }
`
