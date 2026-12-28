import { css } from 'lit'

/** A run's result: one tick a test, after Vercel's and Linear's usage bars, with what it can be narrowed to under it. */
export const runCardSkin = css`
  :host .card {
    padding: 14px 14px 13px;
    border-radius: 11px;
    background:
      radial-gradient(
        120% 90px at 0 0,
        color-mix(in srgb, var(--status) 13%, transparent),
        transparent
      ),
      var(--float);
    box-shadow: var(--rest);
  }
  :host .row {
    margin-bottom: 11px;
  }
  :host .pill {
    gap: 8px;
    font-size: 14px;
    font-weight: 600;
    letter-spacing: -0.012em;
    color: var(--vscode-foreground);
  }
  :host .pill .dot {
    width: 8px;
    height: 8px;
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--status) 22%, transparent);
  }
  :host .count {
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    color: var(--vscode-descriptionForeground);
  }
  :host .count b {
    font-weight: 600;
    color: var(--vscode-foreground);
  }
  :host .progress {
    gap: 0;
    height: 10px;
    border-radius: 4px;
    background: var(--pressed);
  }
  /* A gap after every test's share cuts the bar into ticks. */
  :host .progress:not([data-many]) {
    mask: linear-gradient(90deg, #000 calc(100% - 2px), transparent 0) 0 0 /
      calc(100% / var(--ticks)) 100%;
    border-radius: 0;
  }
  :host .progress > span {
    border-radius: 0;
  }
  :host .progress[data-many] > span + span {
    margin-left: 2px;
  }
  :host .legend {
    gap: 6px;
    margin-top: 11px;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }
  :host .legend button {
    gap: 6px;
    height: 24px;
    padding: 0 9px 0 8px;
    border-radius: 12px;
    background: var(--raised);
    box-shadow: inset 0 0 0 1px var(--hairline);
    transition:
      background-color 0.15s,
      color 0.15s;
  }
  :host .legend button:hover {
    background: var(--pressed);
  }
  :host .legend button[aria-pressed='true'] {
    font-weight: 500;
    color: var(--main-foreground);
    background: var(--main);
  }
  :host .legend i {
    width: 6px;
    height: 6px;
  }
`

export const filterSkin = css`
  :host .field {
    height: 32px;
    padding: 0 10px;
    border-radius: 8px;
    background: var(--raised);
    box-shadow: inset 0 0 0 1px var(--hairline);
  }
  :host .field:focus-within {
    background: var(--float);
    box-shadow: 0 0 0 2px var(--accent);
  }
  :host .field icon-mdi-magnify {
    width: 15px;
    height: 15px;
  }
`

export const sidebarSkin = css`
  :host .top {
    flex-direction: column-reverse;
    gap: 10px;
    padding: 4px 10px 6px 12px;
  }
`

/** Rows stand on the ground: what is picked is lit, what is under the pointer half as much. */
export const entrySkin = css`
  :host .row {
    border-radius: 8px;
    transition: none;
  }
  :host .row:hover {
    background-image: linear-gradient(var(--hover) 0 0);
  }
  :host([selected]) .row {
    background-image: linear-gradient(var(--pressed) 0 0);
  }
  :host ::slotted(label) {
    font-size: 13px;
    letter-spacing: -0.003em;
  }
  :host(:not([has-children])) ::slotted(label),
  :host([state='running']) ::slotted(label) {
    color: var(--vscode-foreground);
  }
  :host([root]) ::slotted(label) {
    font-weight: 550;
  }
  :host([file-row]) ::slotted(label) {
    font-family: var(--vscode-font-family);
  }
  /* A level is a step of 14px; the line under a row starts at its arrow. */
  :host .children {
    margin-left: 13px;
    padding-left: 0;
    border-color: var(--hairline);
  }
  :host .row > button:first-child {
    padding-inline: 6px;
  }
  :host .row-label.pl-9 {
    padding-left: 28px;
  }
  /* The bar over the page has its name in full, and its buttons. */
  :host([selected]) .row:not(:hover, :focus-within) .row-actions {
    visibility: hidden;
  }
  :host([revealed]) ::slotted(label) {
    white-space: nowrap;
  }
  /* The name of what runs is swept by light, after motion-primitives' text shimmer (MIT). */
  :host([state='running']:not([root])) ::slotted(label) {
    color: transparent;
    background: linear-gradient(
        100deg,
        var(--vscode-descriptionForeground) 35%,
        var(--vscode-foreground) 50%,
        var(--vscode-descriptionForeground) 65%
      )
      0 0 / 220% 100%;
    background-clip: text;
    animation: var(--sweep, shimmer 1.8s linear infinite);
  }
  @keyframes shimmer {
    from {
      background-position: 160% 0;
    }
    to {
      background-position: -60% 0;
    }
  }
`

export const explorerSkin = css`
  :host {
    --skeleton-ground: var(--canvas);
  }
  :host header {
    height: 34px;
    padding: 0 12px 0 18px;
  }
  :host header h3 {
    font-weight: 500;
  }
  :host header nav {
    font-size: 15px;
  }
  :host header nav button {
    border-radius: 6px;
  }
  :host wdio-test-suite {
    padding: 0 6px 12px 8px;
  }
  :host wdio-test-suite[slot] {
    padding: 0 0 4px;
  }
  /* A pinned row lies just where its own row did. */
  :host .pinned {
    left: 0;
    right: 0;
  }
  :host .pinned-row {
    padding-left: calc(10px + var(--slot) * 14px);
    border-radius: 8px;
  }
  :host .pinned-row:hover {
    background-image: linear-gradient(var(--hover) 0 0);
  }
  :host .pinned-row[data-selected] {
    background-image: linear-gradient(var(--pressed) 0 0);
  }
  :host .pinned-go {
    font-size: 13px;
    letter-spacing: -0.003em;
  }
  :host .pinned-label.code {
    font: inherit;
    font-weight: 550;
  }
`

export const traceListSkin = css`
  :host header {
    padding: 4px 10px 6px 12px;
  }
  :host ul {
    padding-inline: 8px 6px;
  }
  :host .trace {
    min-height: 32px;
    margin-block: 1px;
    border-radius: 8px;
    font-size: 13px;
  }
  :host .trace:hover {
    background: linear-gradient(var(--hover) 0 0)
      var(--vscode-sideBar-background);
  }
  :host .trace[aria-current='true'] {
    background: linear-gradient(var(--pressed) 0 0)
      var(--vscode-sideBar-background);
  }
  :host .trace[aria-current='true'] .name {
    font-weight: 550;
  }
  :host .step {
    border-radius: 6px;
  }
`

/** Under a test, its actions start right below its name. */
export const actionListSkin = css`
  :host([scoped]) .timeline {
    padding: 0 0 6px 4px;
  }
  :host .timeline {
    padding-inline: 4px;
  }
`

/** Each action's icon on a tile of its kind's colour, the tiles strung on one line. */
export const actionRowSkin = css`
  :host button {
    border-radius: 8px;
    transition: none;
  }
  :host .ic {
    --tone: var(--vscode-descriptionForeground);
    position: relative;
    z-index: 1;
    width: 20px;
    height: 20px;
    margin: 0 9px 0 5px;
    border-radius: 6px;
    background:
      linear-gradient(color-mix(in srgb, var(--tone) 15%, transparent) 0 0),
      var(--vscode-sideBar-background);
  }
  :host .ic > * {
    width: 12px;
    height: 12px;
  }
  :host .ic:has(.text-chartsBlue) {
    --tone: var(--vscode-charts-blue);
  }
  :host .ic:has(.text-chartsPurple) {
    --tone: var(--vscode-charts-purple);
  }
  :host .ic:has(.text-chartsGreen) {
    --tone: var(--vscode-charts-green);
  }
  :host .ic:has(.text-chartsYellow) {
    --tone: var(--vscode-charts-yellow);
  }
  :host .ic:has(.text-chartsRed) {
    --tone: var(--vscode-charts-red);
  }
  /* The line runs from tile to tile, through the rows' own height. */
  :host .ic::before {
    content: '';
    position: absolute;
    inset: -5px auto auto calc(50% - 0.5px);
    width: 1px;
    height: 5px;
    background: var(--hairline);
    box-shadow: 0 25px 0 var(--hairline);
  }
  :host .label {
    font-family: var(--vscode-font-family);
    font-size: 12.5px;
    font-weight: 500;
    letter-spacing: -0.003em;
  }
  :host .label .target {
    margin-left: 2px;
    font: 400 11.5px var(--vscode-editor-font-family);
    letter-spacing: 0;
  }
  :host .time {
    font-weight: 400;
  }
  /* Colour is for what is slow (item.ts, 2 seconds up), and for one action, not a test's total. */
  :host .time:not(.font-semibold),
  :host([expanded]) .time {
    color: var(--vscode-descriptionForeground);
  }
  :host([active]) button {
    background: var(--pressed);
  }
  :host([failed][active]) button {
    background: color-mix(in srgb, var(--vscode-charts-red) 8%, transparent);
  }
`
