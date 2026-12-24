import { css, unsafeCSS } from 'lit'

/** Under this the inspector lies below the page, and its rail on top of it. */
export const NARROW_PX = 1100

/** `wdio-devtools-tabs` with `rail`: every panel's name stays in view beside a panel narrower than a row of them. */
export const tabRailStyles = css`
  :host([rail]) {
    flex-direction: row-reverse;
  }
  :host([rail]) nav {
    flex-direction: column;
    width: 68px;
    padding: 8px 6px;
    border-left: 1px solid var(--hairline);
  }
  :host([rail]) [role='tablist'] {
    flex: 1;
    flex-direction: column;
    gap: 2px;
    overflow: hidden auto;
  }
  :host([rail]) [role='tablist']::before {
    inset: 0 0 auto;
    width: 100%;
    height: var(--pill-h, 0);
    transform: translateY(var(--pill-y, 0));
    border-radius: 10px;
    background: var(--pressed);
    box-shadow: inset -2px 0 0 var(--accent);
  }
  :host([rail]) [role='tablist'][data-pill]::before {
    transition: transform 0.26s var(--ease-out);
  }
  :host([rail]) .tab-btn {
    flex: none;
    flex-direction: column;
    gap: 5px;
    padding: 9px 0 7px;
    border-radius: 10px;
    font-size: 10.5px;
    line-height: 12px;
    font-weight: 450;
  }
  :host([rail]) .tab-btn > :first-child {
    width: 17px;
    height: 17px;
  }
  :host([rail]) .tab-btn:focus-visible {
    outline-offset: -2px;
  }
  :host([rail]) .tab-badge {
    position: absolute;
    top: 3px;
    left: calc(50% + 3px);
    min-width: 15px;
    padding: 0 4px;
    font-size: 9.5px;
    font-weight: 600;
    line-height: 15px;
    text-align: center;
    font-variant-numeric: tabular-nums;
    color: var(--vscode-foreground);
    background: color-mix(in srgb, var(--vscode-foreground) 16%, var(--sheet));
  }
  :host([rail]) .tab-badge--danger {
    color: var(--sheet);
    background: var(--vscode-charts-red);
  }

  @media (width < ${unsafeCSS(NARROW_PX)}px) {
    :host([rail]) {
      flex-direction: column;
    }
    :host([rail]) nav {
      flex-direction: row;
      width: 100%;
      padding: 4px 8px;
      border-left: 0;
      border-bottom: 1px solid var(--hairline);
    }
    :host([rail]) [role='tablist'] {
      flex-direction: row;
      overflow: auto hidden;
    }
    :host([rail]) [role='tablist']::before {
      width: var(--pill-w, 0);
      transform: translateX(var(--pill-x, 0));
      border-radius: 8px;
      box-shadow: inset 0 -2px 0 var(--accent);
    }
    :host([rail]) .tab-btn {
      flex-direction: row;
      gap: 6px;
      height: 32px;
      padding: 0 10px;
      font-size: 12px;
    }
    :host([rail]) .tab-btn > :first-child {
      width: 15px;
      height: 15px;
    }
    :host([rail]) .tab-badge {
      position: static;
    }
  }
`
