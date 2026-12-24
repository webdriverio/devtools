import { css, unsafeCSS } from 'lit'

import { NARROW_PX } from './tab-rail-styles.js'

/** Under this the tree opens over the page instead of standing beside it. */
export const SMALL_PX = 820

/** The shell: the ground, the sheet on it, and what stands on the sheet. */
export const studioStyles = css`
  :host {
    display: block;
    position: relative;
    flex: 1;
    min-width: 0;
    height: 100%;
  }
  .row {
    position: relative;
    display: flex;
    height: 100%;
  }

  /* On the ground itself: no panel around it. */
  .tree {
    /* What lies on it, pinned rows say, has its colour. */
    --vscode-sideBar-background: var(--canvas);
    flex: 0 0 auto;
    display: flex;
    flex-direction: column;
    min-width: 0;
    overflow: hidden;
  }
  .tree > slot::slotted(*),
  .tree > wdio-devtools-sidebar {
    flex: 1;
    min-height: 0;
    height: auto;
  }
  .tree > wdio-devtools-trace-verdict {
    padding: 4px 12px 0;
  }
  .list-name {
    flex: none;
    padding: 14px 18px 6px;
    font-size: 11.5px;
    font-weight: 500;
    color: var(--vscode-descriptionForeground);
  }
  .tree .actions {
    flex: 1;
    min-height: 0;
    overflow: hidden auto;
    padding: 0 4px;
  }
  .again {
    flex: none;
    padding: 8px 12px 12px;
  }
  .again button {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    width: 100%;
    height: 34px;
    border-radius: 9px;
    font-size: 12.5px;
    font-weight: 500;
    color: var(--vscode-foreground);
    background: var(--float);
    box-shadow: var(--rest);
    cursor: pointer;
    transition:
      background-color 0.15s,
      transform 0.15s var(--ease-out);
  }
  .again button:hover {
    background: linear-gradient(var(--hover) 0 0) var(--float);
  }
  .again button:active {
    transform: scale(0.98);
  }
  .again button > * {
    width: 14px;
    height: 14px;
    color: var(--vscode-charts-red);
  }
  .scrim {
    display: none;
  }

  /* The one raised thing, lit from above by how its test went. */
  .sheet {
    --glow: var(--vscode-foreground);
    --glow-share: 4%;
    position: relative;
    flex: 1;
    display: flex;
    flex-direction: column;
    min-width: 0;
    margin: 0 8px 8px 0;
    border-radius: 12px;
    overflow: hidden;
    background: var(--sheet);
    box-shadow: var(--sheet-edge);
  }
  .sheet::before {
    content: '';
    position: absolute;
    inset: 0 0 auto;
    height: 220px;
    background: radial-gradient(
      46% 100% at 30% 0,
      color-mix(in srgb, var(--glow) var(--glow-share), transparent),
      transparent
    );
    pointer-events: none;
  }
  .sheet[data-state='failed'] {
    --glow: var(--vscode-charts-red);
    --glow-share: 13%;
  }
  .sheet[data-state='passed'] {
    --glow: var(--vscode-charts-green);
    --glow-share: 10%;
  }
  .sheet[data-state='running'] {
    --glow: var(--vscode-charts-blue);
    --glow-share: 13%;
  }
  .sheet > slot::slotted(*) {
    flex: 1;
    min-height: 0;
  }

  .crumbs {
    flex: none;
    display: flex;
    align-items: center;
    gap: 10px;
    height: 48px;
    padding: 0 10px 0 14px;
    border-bottom: 1px solid var(--hairline);
    container-type: inline-size;
  }
  .stepper {
    flex: none;
    display: flex;
    margin-left: -6px;
  }
  .tool {
    flex: none;
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border-radius: 7px;
    color: var(--vscode-descriptionForeground);
    cursor: pointer;
    transition:
      background-color 0.15s,
      color 0.15s;
  }
  .tool:hover:not([aria-disabled='true']) {
    color: var(--vscode-foreground);
    background: var(--hover);
  }
  .tool:active:not([aria-disabled='true']) {
    background: var(--pressed);
  }
  .tool[aria-pressed='true'] {
    color: var(--vscode-foreground);
    background: var(--pressed);
  }
  .tool[aria-disabled='true'] {
    opacity: 0.35;
    cursor: default;
  }
  .tool > * {
    width: 16px;
    height: 16px;
  }
  .open-tree {
    display: none;
  }
  .path {
    flex: 0 1 auto;
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    font-size: 13px;
    white-space: nowrap;
    color: var(--vscode-descriptionForeground);
  }
  .path > icon-lucide-chevron-right {
    flex: none;
    width: 12px;
    height: 12px;
    opacity: 0.6;
  }
  .part {
    flex: 0 8 auto;
    min-width: 4ch;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .path h2 {
    flex: 0 1 auto;
    min-width: 8ch;
    overflow: hidden;
    text-overflow: ellipsis;
    font-size: 13px;
    font-weight: 550;
    letter-spacing: -0.006em;
    color: var(--vscode-foreground);
  }

  .chip {
    --tone: var(--vscode-descriptionForeground);
    position: relative;
    flex: none;
    display: flex;
    align-items: center;
    gap: 6px;
    height: 24px;
    padding: 0 9px 0 8px;
    border-radius: 12px;
    font-size: 12px;
    font-weight: 500;
    color: color-mix(in srgb, var(--tone) 85%, var(--vscode-foreground));
    background: color-mix(in srgb, var(--tone) 11%, transparent);
  }
  .chip i {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: currentColor;
  }
  .chip small {
    font-size: 11.5px;
    font-weight: 400;
    font-variant-numeric: tabular-nums;
  }
  .chip[data-state='passed'] {
    --tone: var(--vscode-charts-green);
  }
  .chip[data-state='failed'] {
    --tone: var(--vscode-charts-red);
  }
  .chip[data-state='running'] {
    --tone: var(--vscode-charts-blue);
  }
  /* A light going round its edge while it runs, after Magic UI's border beam (MIT). */
  .chip[data-state='running']::before {
    content: '';
    position: absolute;
    inset: 0;
    padding: 1px;
    border-radius: inherit;
    background: conic-gradient(
      from var(--beam),
      transparent 60%,
      var(--tone) 92%,
      transparent
    );
    mask:
      linear-gradient(#000 0 0) content-box exclude,
      linear-gradient(#000 0 0);
    animation: beam 2.4s linear infinite;
  }
  @keyframes beam {
    to {
      --beam: 360deg;
    }
  }

  .acts {
    flex: none;
    display: flex;
    align-items: center;
    gap: 6px;
    margin-left: auto;
  }
  .act {
    display: flex;
    align-items: center;
    gap: 7px;
    height: 28px;
    padding: 0 11px 0 9px;
    border-radius: 7px;
    font-size: 12.5px;
    font-weight: 500;
    white-space: nowrap;
    color: var(--main-foreground);
    background: var(--main);
    cursor: pointer;
    transition:
      background-color 0.15s,
      transform 0.15s var(--ease-out);
  }
  .act:hover {
    background: var(--main-hover);
  }
  .act:active {
    transform: scale(0.97);
  }
  .act > :first-child {
    width: 13px;
    height: 13px;
  }
  .act.quiet {
    color: var(--vscode-foreground);
    background: var(--raised);
    box-shadow: inset 0 0 0 1px var(--hairline);
  }
  .act.quiet:hover {
    background: var(--pressed);
  }
  @container (width < 720px) {
    .act {
      padding: 0 8px;
    }
    .act span {
      position: absolute;
      clip-path: inset(50%);
    }
  }
  @container (width < 480px) {
    .part,
    .path > icon-lucide-chevron-right {
      display: none;
    }
  }

  .body {
    position: relative;
    flex: 1;
    display: flex;
    min-height: 0;
  }
  .work {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
  }

  .stage {
    position: relative;
    flex: 1;
    min-height: 0;
    padding: 18px 20px 10px;
    overflow: hidden;
    isolation: isolate;
  }
  /* Magic UI's dot pattern (MIT), fading before it meets an edge. */
  .stage::before {
    content: '';
    position: absolute;
    inset: 0;
    z-index: -2;
    background: radial-gradient(var(--dots) 1px, transparent 1.2px) center /
      18px 18px;
    mask: radial-gradient(ellipse at center, #000 40%, transparent 88%);
  }
  /* The page lights what is behind it, after Magic UI's backlight (MIT). */
  .light {
    position: absolute;
    inset: 14% 12%;
    z-index: -1;
    background: center / cover;
    filter: blur(44px) saturate(1.5);
    opacity: var(--page-light-opacity);
    transition: background-image 0.4s;
    will-change: transform;
  }
  .stage wdio-devtools-browser {
    height: 100%;
  }

  .waiting {
    position: absolute;
    inset: 0;
    display: grid;
    /* Under the shapes of the page that is waited for. */
    align-content: end;
    justify-items: center;
    gap: 6px;
    padding: 0 20px 12%;
    text-align: center;
    font-size: 14px;
    font-weight: 500;
  }
  /* After motion-primitives' text shimmer (MIT), as the running test's name. */
  .waiting span {
    color: transparent;
    background: linear-gradient(
        100deg,
        var(--vscode-descriptionForeground) 35%,
        var(--vscode-foreground) 50%,
        var(--vscode-descriptionForeground) 65%
      )
      0 0 / 220% 100%;
    background-clip: text;
    animation: shimmer 1.8s linear infinite;
  }
  /* A browser is there before this is. */
  .waiting .slow {
    max-width: 30ch;
    text-wrap: balance;
    font-size: 12.5px;
    font-weight: 400;
    color: var(--vscode-descriptionForeground);
    animation: slow 0.4s 6s both;
  }
  @keyframes slow {
    from {
      opacity: 0;
    }
  }
  @keyframes shimmer {
    from {
      background-position: 160% 0;
    }
    to {
      background-position: -60% 0;
    }
  }

  .deck {
    flex: none;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 8px 20px 14px;
  }

  .inspector {
    flex: 0 0 auto;
    display: flex;
    min-width: 0;
    border-left: 1px solid var(--hairline);
  }
  .inspector[hidden] {
    display: none;
  }
  .widen {
    margin: 4px auto 0;
  }

  .spoken {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }

  @media (width < ${unsafeCSS(NARROW_PX)}px) {
    /* Room for all of it, or it scrolls: the page is never squeezed out. */
    .body {
      flex-direction: column;
      overflow: hidden auto;
    }
    .work {
      flex: 1 0 auto;
    }
    .stage {
      flex-basis: 190px;
      padding: 12px 16px 6px;
    }
    .inspector {
      flex: 0 0 max(38%, 220px) !important;
      border-left: 0;
      border-top: 1px solid var(--hairline);
    }
  }
  @media (width < ${unsafeCSS(SMALL_PX)}px) {
    .sheet {
      margin-left: 8px;
    }
    .open-tree {
      display: grid;
      margin-left: -6px;
    }
    .sheet > .open-tree {
      position: absolute;
      inset: 8px auto auto 14px;
      z-index: 1;
    }
    .tree-grip {
      display: none;
    }
    .tree {
      position: absolute;
      inset: 0 auto 8px 8px;
      z-index: 20;
      outline: none;
      width: min(340px, calc(100% - 56px));
      border-radius: 12px;
      background: var(--float);
      box-shadow: var(--lift);
      visibility: hidden;
      opacity: 0;
      transform: translateX(-16px);
      transition:
        opacity 0.18s var(--ease-out),
        transform 0.18s var(--ease-out),
        visibility 0s 0.18s;
    }
    [data-tree-open] .tree {
      visibility: visible;
      opacity: 1;
      transform: none;
      transition-delay: 0s;
    }
    [data-tree-open] .scrim {
      display: block;
      position: absolute;
      inset: 0;
      z-index: 15;
      background: rgb(0 0 0 / 0.4);
    }
  }
`
