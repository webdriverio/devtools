import { css } from 'lit'

/** A failure as a card of its own, its message the largest thing in it. */
export const errorsSkin = css`
  :host .error-entry {
    padding: 16px;
    gap: 12px;
  }
  :host .error-entry:has(wdio-devtools-failure-cause) {
    gap: 12px;
  }
  :host .error-facts {
    position: relative;
    gap: 10px;
    padding: 14px;
    border-radius: 10px;
    background: linear-gradient(
      color-mix(in srgb, var(--vscode-charts-red) 9%, transparent),
      color-mix(in srgb, var(--vscode-charts-red) 3%, transparent)
    );
    box-shadow: inset 0 0 0 1px
      color-mix(in srgb, var(--vscode-charts-red) 20%, transparent);
  }
  :host .error-title {
    order: 1;
    font-size: 12px;
    font-weight: 400;
    line-height: 1.5;
    color: var(--vscode-descriptionForeground);
  }
  :host .error-message {
    order: 0;
    font-size: 14px;
    font-weight: 550;
    line-height: 1.45;
    letter-spacing: -0.008em;
    color: var(--vscode-foreground);
  }
  :host .error-more {
    margin-top: 6px;
    font-size: 12.5px;
    font-weight: 400;
    line-height: 1.5;
    letter-spacing: 0;
    color: var(--vscode-descriptionForeground);
  }
  :host .error-facts > :not(.error-title, .error-message) {
    order: 2;
  }
  :host .error-loc {
    font-size: 12px;
    font-weight: 400;
    color: var(--vscode-charts-blue);
    text-decoration: none;
  }
  :host .error-loc:hover {
    text-decoration: underline;
  }
  :host .error-diff {
    gap: 6px 14px;
    padding: 10px 12px;
    border-radius: 8px;
    font-size: 12px;
    background: var(--sheet);
    box-shadow: inset 0 0 0 1px var(--hairline);
  }
  :host .error-diff .label {
    font-family: var(--vscode-font-family);
  }
`

export const sourceSkin = css`
  :host {
    container-type: inline-size;
  }
  :host .cm-editor {
    padding-top: 6px;
    font-size: 12px;
  }
  :host .cm-scroller {
    font-family: var(--vscode-editor-font-family);
  }
  :host .cm-editor:not(.cm-focused) :is(.cm-activeLine, .cm-activeLineGutter) {
    background: none;
  }
  :host .cm-gutters {
    color: var(--vscode-descriptionForeground);
  }
  :host .src-files {
    padding: 8px 10px;
    background: none;
    border-bottom: 1px solid var(--hairline);
  }
  :host .src-file {
    margin: 0;
    padding: 5px 10px;
    border-radius: 7px;
    background: none;
  }
  :host .src-file.active {
    background: var(--pressed);
  }
  :host .src-file.active::before,
  :host .src-file.active::after {
    display: none;
  }
  :host .src-files:empty {
    display: none;
  }
  :host .src-meta {
    min-height: 40px;
    padding: 6px 10px 6px 16px;
    border-bottom: 1px solid var(--hairline);
  }
  :host .src-path {
    font: 12px var(--vscode-font-family);
  }
  :host .src-act {
    padding: 4px 9px;
    border: 0;
    border-radius: 7px;
    background: var(--raised);
    box-shadow: inset 0 0 0 1px var(--hairline);
  }
  :host .cs-chip {
    border: 0;
  }
  @container (width < 520px) {
    :host .src-meta {
      flex-wrap: wrap;
      gap: 6px 10px;
      padding-block: 10px;
    }
    :host .src-path {
      flex: 1 1 100%;
    }
  }
`

export const logSkin = css`
  :host .cmd-head {
    flex-wrap: wrap;
    gap: 4px 10px;
    padding: 13px 16px;
  }
  :host .cmd-name {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  :host .cmd-head > :nth-child(2) {
    flex: 0 1 auto;
    max-width: calc(100% - 20px);
  }
  :host .cmd-name {
    font: 600 13.5px var(--vscode-font-family);
    letter-spacing: -0.01em;
  }
  :host .cmd-target {
    font-size: 12px;
  }
  :host .cmd-body {
    padding: 16px;
    gap: 20px;
  }
  :host .dsec > h4 {
    font-size: 12px;
    font-weight: 500;
    letter-spacing: 0;
    text-transform: none;
  }
`

export const metadataSkin = css`
  :host .meta {
    padding: 16px;
    gap: 18px;
  }
  :host .meta-sec h4 button {
    font-weight: 500;
    color: var(--vscode-descriptionForeground);
  }
  :host .meta-card {
    border: 0;
    background: none;
    border-radius: 10px;
    box-shadow: inset 0 0 0 1px var(--hairline);
  }
  :host .mrow {
    grid-template-columns: minmax(96px, 34%) 1fr;
    padding: 9px 13px;
  }
  :host .mrow .k {
    font-family: var(--vscode-font-family);
    font-size: 12px;
  }
  :host .mrow .v {
    font-size: 11.5px;
  }
`

export const causeSkin = css`
  :host section {
    border-radius: 10px;
    background: var(--float);
    box-shadow: var(--rest);
  }
  :host .first {
    gap: 6px;
    padding: 13px 14px 14px;
  }
  :host h3 {
    font-size: 12px;
    font-weight: 500;
  }
  :host .headline {
    font-size: 14px;
    font-weight: 550;
    line-height: 1.45;
    letter-spacing: -0.008em;
  }
  :host .suggestions {
    display: block;
    width: 100%;
    margin-top: 4px;
  }
  :host .suggestions ul {
    gap: 0;
    margin-top: 6px;
    border-radius: 8px;
    box-shadow: inset 0 0 0 1px var(--hairline);
  }
  /* What it is, over how to find it. */
  :host .suggestions li {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto auto;
    gap: 2px 6px;
    padding: 8px 8px 8px 12px;
  }
  :host .suggestions li + li {
    border-top: 1px solid var(--hairline);
  }
  :host .suggestions li > span {
    grid-column: 1;
    font-weight: 500;
  }
  :host .suggestions code {
    grid-area: 2 / 1;
    justify-self: start;
    padding: 0;
    background: none;
  }
  :host .suggestions li > :nth-child(n + 3) {
    grid-row: 1 / span 2;
    align-self: center;
  }
  :host .proof {
    font-weight: 500;
    color: var(--vscode-charts-blue);
  }
  :host h4 {
    font-weight: 500;
  }
`

/** Nothing to see is said in words alone. */
export const emptySkin = css`
  :host .empty-state-icon {
    display: none;
  }
  :host .empty-state-text {
    font-size: 13px;
    font-weight: 500;
    color: var(--vscode-foreground);
  }
  :host .empty-state-detail {
    font-size: 12.5px;
  }
`

export const a11ySkin = css`
  :host .copybar {
    height: 40px;
    padding: 0 16px;
    background: none;
    border-color: var(--hairline);
    font-family: var(--vscode-font-family);
    font-size: 12px;
  }
  :host .copybar .loc {
    font: 11.5px var(--vscode-editor-font-family);
  }
  :host .tree {
    padding: 12px 10px;
  }
  :host .node:hover {
    background: var(--hover);
  }
  /* Unseen, it still took the name's room. */
  :host .node:not(:hover, .hot) .sel {
    display: none;
  }
  :host .role {
    color: var(--vscode-charts-purple);
  }
  :host .nm {
    color: var(--vscode-foreground);
  }
`

export const transcriptSkin = css`
  :host pre {
    padding: 16px 52px 16px 16px;
  }
  :host button {
    border: 0;
    border-radius: 7px;
    background: var(--float);
    box-shadow: var(--rest);
  }
`
