import { css } from 'lit'

export const sourceStyles = css`
  :host {
    display: flex;
    width: 100%;
    height: 100%;
  }

  .source-root {
    position: relative;
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
    overflow: hidden;
  }

  /* One row: the file's name gives way first, then its folder. */
  .src-toolbar {
    display: flex;
    flex: none;
    align-items: center;
    gap: 6px;
    height: 44px;
    padding: 0 8px;
    border-bottom: 1px solid var(--hairline);
  }
  .src-folder {
    overflow: hidden;
    flex: 0 1000 auto;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 12.5px;
    color: var(--vscode-descriptionForeground);
  }

  .cs-chip {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 7px;
    height: 24px;
    padding: 0 9px;
    border-radius: 12px;
    font-size: 12px;
    font-weight: 500;
    white-space: nowrap;
    color: var(--vscode-foreground);
    background: color-mix(in srgb, var(--step) 13%, transparent);
    --step: var(--vscode-charts-green);
    transition: background-color 0.15s;
  }
  .cs-chip.failed {
    --step: var(--vscode-charts-red);
  }
  .cs-chip:hover {
    background: color-mix(in srgb, var(--step) 22%, transparent);
  }
  .cs-chip .dot {
    flex: none;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--step);
  }
  /* A long name gives way here, and stands whole in the chip's title. */
  .cs-chip .wide {
    max-width: 200px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .cs-chip .ln {
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 11.5px;
    color: var(--vscode-descriptionForeground);
  }

  .src-end {
    display: flex;
    flex: none;
    align-items: center;
    gap: 4px;
    margin-left: auto;
  }
  .src-act {
    display: inline-flex;
    padding: 6px;
    border-radius: 5px;
    font-size: 12px;
    color: var(--vscode-descriptionForeground);
  }
  .src-act:hover {
    color: var(--vscode-foreground);
    background: var(--vscode-toolbar-hoverBackground);
  }
  .cs-chip:focus-visible,
  .src-act:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }

  @container (width < 520px) {
    .src-folder,
    .cs-chip .wide {
      display: none;
    }
  }
  @container (width >= 520px) {
    .cs-chip .narrow {
      display: none;
    }
  }

  .source-container {
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }

  .src-empty {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
    text-align: center;
    font-family: var(--vscode-font-family, sans-serif);
    font-size: 12px;
    color: var(--vscode-descriptionForeground);
    background: var(--vscode-editor-background);
  }

  .cm-editor {
    width: 100%;
    height: 100%;
    padding: 10px 0px;
    font-size: 12.5px;
  }
  .cm-content {
    padding: 0 !important;
  }

  .cm-editor,
  .cm-gutters {
    background-color: var(--vscode-editor-background) !important;
    border: none !important;
  }

  .cm-callsite {
    background-color: color-mix(in srgb, var(--cs) 16%, transparent) !important;
    box-shadow: inset 3px 0 0 var(--cs);
  }
`
