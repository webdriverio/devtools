import { css } from 'lit'

/** Height of the captured pages in the strip. */
export const FILM_HEIGHT_PX = 44

/** The player's timeline: what the page showed, what ran, and where playback is. */
export const timelineStyles = css`
  :host {
    display: block;
    min-width: 0;
    color: var(--vscode-foreground);
  }

  .strip {
    position: relative;
    border-radius: 8px;
    cursor: ew-resize;
    user-select: none;
    touch-action: none;
    /* The playhead's grip reaches past the ends. */
    overflow: clip;
    overflow-clip-margin: 8px;
  }
  .strip:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 4px;
  }

  .film {
    position: relative;
    height: ${FILM_HEIGHT_PX}px;
    border-radius: 8px;
    overflow: hidden;
    background: var(--raised);
  }
  .film.empty {
    display: grid;
    place-items: center;
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
  }
  .thumb {
    position: absolute;
    inset-block: 0;
    border-radius: 6px;
    background: var(--raised) left / auto 100% repeat-x;
    filter: brightness(var(--film-brightness));
  }
  /* Over a picture still being read; uncovers it once it is there. */
  .thumb::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: inherit;
    background: var(--raised);
    opacity: 0;
    transition: opacity 0.32s var(--ease-out);
  }
  .thumb[data-waiting]::after {
    opacity: 1;
    background: var(--waiting-light), var(--raised);
    animation: light-passes 1.5s linear infinite;
  }
  /* Where the page changed. */
  .thumb + .thumb {
    border-left: 2px solid var(--vscode-sideBar-background);
  }

  .test-mark {
    position: absolute;
    inset: 0 auto 16px;
    width: 1px;
    background: var(--vscode-foreground);
    opacity: 0.55;
    z-index: 1;
  }

  .actions {
    position: relative;
    height: 20px;
    margin-top: 4px;
  }
  .action {
    --bar: var(--vscode-descriptionForeground);
    position: absolute;
    inset-block: 0;
    min-width: 4px;
    overflow: hidden;
    box-sizing: border-box;
    border-radius: 5px;
    background: color-mix(in srgb, var(--bar) 26%, transparent);
    box-shadow: inset 0 0 0 1px transparent;
    font: 10.5px/20px var(--vscode-editor-font-family);
    white-space: nowrap;
    transition:
      background-color 0.2s,
      box-shadow 0.2s;
    /* Names itself only when it is wide enough to be read. */
    container-type: inline-size;
  }
  .action.failed {
    --bar: var(--vscode-charts-red);
  }
  .action.keyboard {
    --bar: var(--vscode-charts-green);
  }
  .action.pointer {
    --bar: var(--vscode-charts-blue);
  }
  .action.now {
    background: color-mix(in srgb, var(--bar) 46%, transparent);
    box-shadow: inset 0 0 0 1px var(--bar);
  }
  .action span {
    display: none;
    padding: 0 6px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  @container (min-width: 44px) {
    .action span {
      display: block;
    }
  }

  .ruler {
    position: relative;
    height: 16px;
    font-size: 10px;
    line-height: 18px;
    color: var(--vscode-descriptionForeground);
    font-variant-numeric: tabular-nums;
  }
  .ruler span {
    position: absolute;
    transform: translateX(-50%);
    white-space: nowrap;
  }

  /* Dims what has not played yet. */
  .ahead {
    position: absolute;
    inset: 0 0 16px;
    background: var(--vscode-sideBar-background);
    opacity: 0.3;
    transform-origin: right;
    pointer-events: none;
  }

  /* As wide as the strip, so moving it by a share of itself needs no layout. */
  .playhead {
    position: absolute;
    inset: 0 0 14px;
    pointer-events: none;
  }
  .playhead::before,
  .playhead::after {
    content: '';
    position: absolute;
    left: -1px;
    width: 2px;
    inset-block: 0;
    border-radius: 2px;
    background: var(--accent);
  }
  .playhead::after {
    left: -5px;
    top: -3px;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 30%, transparent);
  }
  .strip:not(.moving) :is(.playhead, .ahead) {
    transition: transform 0.32s var(--ease-out);
  }

  .aim {
    position: absolute;
    inset: 0 auto 14px;
    width: 1px;
    background: var(--vscode-foreground);
    opacity: 0.5;
    pointer-events: none;
  }

  .preview {
    position: fixed;
    inset: auto;
    margin: 0;
    padding: 6px;
    border: 1px solid var(--hairline);
    border-radius: 12px;
    background: var(--vscode-editorWidget-background);
    color: var(--vscode-foreground);
    box-shadow: 0 12px 36px rgba(0, 0, 0, 0.35);
    pointer-events: none;
    opacity: 0;
    translate: 0 6px;
    transition:
      opacity 0.16s,
      translate 0.16s var(--ease-out),
      overlay 0.16s allow-discrete,
      display 0.16s allow-discrete;
  }
  .preview:popover-open {
    opacity: 1;
    translate: 0 0;
  }
  @starting-style {
    .preview:popover-open {
      opacity: 0;
      translate: 0 6px;
    }
  }
  .preview img {
    display: block;
    width: 100%;
    border-radius: 7px;
    background: #fff;
  }
  .preview p {
    margin: 0;
    padding: 6px 4px 2px;
    font-size: 11.5px;
    line-height: 1.4;
    color: var(--vscode-descriptionForeground);
    overflow-wrap: anywhere;
  }
  .preview .test {
    padding-bottom: 0;
    font-weight: 600;
    color: var(--vscode-foreground);
  }
  .preview b {
    margin-right: 4px;
    color: var(--vscode-foreground);
    font-variant-numeric: tabular-nums;
  }
  .preview span {
    font-family: var(--vscode-editor-font-family);
    color: var(--vscode-foreground);
  }
  .preview .failed {
    color: var(--vscode-charts-red);
  }
`
