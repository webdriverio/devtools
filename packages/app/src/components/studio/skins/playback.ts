import { css } from 'lit'

/** The button that plays is the one in the main colour. */
const playButton = css`
  :host button {
    border-radius: 8px;
    transition:
      background-color 0.15s,
      color 0.15s,
      transform 0.15s var(--ease-out);
  }
  :host button:hover {
    background: var(--hover);
  }
  :host button:active {
    scale: none;
    transform: scale(0.95);
  }
  :host button.play {
    border-radius: 50%;
    color: var(--main-foreground);
    background: var(--main);
    box-shadow: var(--rest);
  }
  :host button.play:hover {
    color: var(--main-foreground);
    background: var(--main-hover);
  }
`

export const controlsSkin = [
  playButton,
  css`
    :host {
      container-type: inline-size;
    }
    /* The step's name is over the page too, and the end of the clock on the ruler. */
    @container (width < 480px) {
      :host time + time,
      :host ::slotted(*) {
        display: none !important;
      }
    }
    :host time {
      font-weight: 500;
      font-size: 12px;
    }
    :host .play {
      width: 34px;
      height: 34px;
    }
    :host .play > * {
      width: 20px;
      height: 20px;
    }
    :host select {
      height: 28px;
      padding: 0 8px;
      border-radius: 7px;
      background: var(--raised);
      box-shadow: inset 0 0 0 1px var(--hairline);
    }
  `
]

export const timelineSkin = css`
  :host {
    container-type: inline-size;
  }
  @container (width < 480px) {
    :host .ruler span:nth-child(even) {
      display: none;
    }
  }
  /* Where the trace fails, found before anything is read. */
  .fail-mark {
    position: absolute;
    top: 3px;
    z-index: 1;
    width: 7px;
    height: 7px;
    margin-left: -3.5px;
    border-radius: 50%;
    background: var(--vscode-charts-red);
    box-shadow: 0 0 0 2px var(--sheet);
    pointer-events: none;
  }
  :host .strip {
    border-radius: 9px;
  }
  :host .film {
    border-radius: 9px;
    box-shadow: inset 0 0 0 1px var(--hairline);
  }
  :host .thumb {
    border-radius: 0;
  }
  :host .film::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: inherit;
    box-shadow: inset 0 0 0 1px var(--hairline);
    pointer-events: none;
  }
  :host .actions {
    height: 22px;
    margin-top: 6px;
  }
  :host .action {
    border-radius: 6px;
    background: color-mix(in srgb, var(--bar) 15%, transparent);
    font: 500 11px/22px var(--vscode-font-family);
  }
  :host .action.now {
    background: color-mix(in srgb, var(--bar) 28%, transparent);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--bar) 70%, transparent);
  }
  :host .ruler {
    font-size: 10.5px;
  }
  :host .playhead::before {
    left: -0.75px;
    width: 1.5px;
    background: var(--accent);
  }
  :host .playhead::after {
    top: -3px;
    left: -4.5px;
    width: 9px;
    height: 9px;
    background: var(--accent);
    box-shadow:
      0 0 0 2px var(--sheet),
      0 0 16px 1px color-mix(in srgb, var(--accent) 55%, transparent);
  }
  :host .preview {
    border: 0;
    border-radius: 11px;
    background: var(--float);
    box-shadow: var(--lift);
  }
`

export const transportSkin = [
  playButton,
  css`
    :host {
      height: 48px;
      gap: 4px;
      padding: 0;
      border-radius: 0;
      background: none;
      box-shadow: none;
    }
    :host button.play {
      width: 34px;
      height: 34px;
      margin-inline: 2px;
      font-size: 20px;
    }
    :host .middle {
      padding: 0 12px;
    }
    :host .now .action {
      font-weight: 500;
    }
    :host .peek {
      background: var(--float);
      box-shadow: var(--lift);
    }
    :host .head::before {
      background: var(--accent);
      box-shadow:
        0 0 0 2px var(--sheet),
        0 0 14px color-mix(in srgb, var(--accent) 55%, transparent);
    }
    :host button.live {
      padding: 0 11px;
      box-shadow: inset 0 0 0 1px var(--hairline);
      background: var(--raised);
    }
  `
]
