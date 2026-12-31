import { css } from 'lit'

/** Component styles for `<wdio-devtools-snapshot>`. Pulled out of snapshot.ts
 *  so the main component file stays focused on the iframe/screencast logic. */
export const snapshotStyles = css`
  :host {
    width: 100%;
    height: 100%;
    display: flex;
    padding: 6px !important;
    align-items: center;
    justify-content: center;
    box-sizing: border-box !important;
  }

  /* A device frame owns its column, which already provides the backdrop and the
     gap, so the host's own 1.25rem is 40px of height and width spent on
     nothing. It is spent OUTSIDE the box deviceFrameSize measures, so the frame
     came out 40px short on each axis — and because a portrait frame's width
     follows its height, the lost height cost width a second time. */
  :host([device-frame]) {
    padding: 0.25rem !important;
  }

  section {
    box-sizing: border-box;
    width: calc(100% - 0px); /* host padding already applied */
    height: calc(100% - 0px);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    background: var(--vscode-sideBar-background);
    border-radius: 12px;
    box-shadow:
      0 0 0 1px var(--hairline),
      0 18px 50px -12px rgba(0, 0, 0, 0.4);
  }

  /* Several browsers run at once: the others lie behind this one, which leaves room for their title bars until the last has gone. */
  :host([several]) {
    padding-top: var(--behind) !important;
  }
  :host([several]) section {
    position: relative;
    isolation: isolate;
    overflow: visible;
    translate: 0 var(--lowered, 0);
    transition: translate 0.28s var(--ease-out);
  }
  :host([several]) section:not(.on-phone) header {
    border-radius: 11px 11px 0 0;
    background: var(--float);
    box-shadow: 0 -1px 0 var(--hairline);
  }
  :host([several]) section:not(.on-phone) .screen {
    overflow: hidden;
    border-radius: 0 0 11px 11px;
    background: var(--float);
  }
  /* A phone has no window to lie behind. */
  :host([several]) .on-phone {
    --tuck: 0px;
  }
  :host([stacked='passed']) section:not(.on-phone) {
    outline: 1px solid
      color-mix(in srgb, var(--vscode-charts-green) 55%, transparent);
  }
  :host([stacked='failed']) section:not(.on-phone) {
    outline: 1px solid
      color-mix(in srgb, var(--vscode-charts-red) 55%, transparent);
  }

  header {
    flex: none;
    gap: 8px;
    min-height: 38px;
    padding: 0 10px;
  }
  .address {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    flex: 1;
    min-width: 0;
    height: 26px;
    padding: 0 10px;
    border-radius: 8px;
    font-size: 12px;
    color: var(--vscode-descriptionForeground);
    background: var(--raised);
  }
  .address > :first-child {
    flex: none;
    width: 13px;
    height: 13px;
  }

  .page-tools {
    display: flex;
    align-items: center;
    gap: 2px;
    flex: none;
  }
  .page-tools output {
    margin-right: 6px;
    font-size: 11.5px;
    color: var(--vscode-descriptionForeground);
  }
  .page-tool {
    display: inline-grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border-radius: 8px;
    color: var(--vscode-descriptionForeground, #8b8b96);
    transition:
      background-color 0.15s,
      color 0.15s;
  }
  .page-tool:hover {
    color: var(--vscode-foreground);
    background: var(--raised);
  }
  .page-tool[aria-pressed='true'] {
    background: var(--accent, #ff6a3d);
    color: var(--accent-foreground);
  }
  .page-tool:focus-visible {
    outline: 2px solid var(--accent, #ff6a3d);
    outline-offset: 1px;
  }
  .page-tool > * {
    width: 16px;
    height: 16px;
  }
  .page-tool.pick {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    width: auto;
    padding: 0 10px;
    font-size: 12px;
  }

  .frame-dot {
    border-radius: 50%;
    height: 9px;
    width: 9px;
    margin-right: -2px;
    flex-shrink: 0;
  }

  .frame-dot:nth-child(1) {
    background-color: var(--vscode-notificationsErrorIcon-foreground, #e51400);
  }

  .frame-dot:nth-child(2) {
    background-color: var(
      --vscode-notificationsWarningIcon-foreground,
      #bf8803
    );
  }

  .frame-dot:nth-child(3) {
    background-color: var(--vscode-ports-iconRunningProcessForeground, #369432);
  }

  iframe {
    /* A replayed page that asks which theme it is in gets the system's, not the dashboard's. */
    color-scheme: light dark;
    background-color: white;
    position: absolute;
    top: 0;
    left: 0;
    border: none;
  }

  /* The page before, over the next one until that can be seen. */
  iframe.before {
    z-index: 1;
  }

  /* Device frame: the header states what the capture came off, in place of an
     address bar a native session could only have filled with "unknown".
     NB: no backticks in this file — the rules live in a tagged template. */
  .device-chrome {
    padding: 0.45rem 0.25rem;
    gap: 0.5rem;
  }

  .device-label {
    flex: 1;
    min-width: 0;
    padding-left: 0.5rem;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.02em;
    color: var(--vscode-descriptionForeground, #ccc);
  }

  .screenshot-overlay {
    position: absolute;
    inset: 0;
    background: var(--vscode-editor-background, #111);
    display: flex;
    align-items: flex-start;
    justify-content: center;

    overflow: hidden;
  }

  /* The capture fills the pane and contains inside it — the same fit as the
     screencast branch. Bounding the width alone scaled a portrait capture up to
     the pane width, overflowed its height, and the wrapper's overflow:hidden
     clipped the remainder: a 1206x2622 phone screen showed 17% of itself at
     5.9x in a 1240x457 pane. */
  .screenshot-overlay img {
    width: 100%;
    height: 100%;
    object-fit: contain;
    display: block;
  }

  /* Lies where the replayed page is, at the size it is drawn at. */
  .stand-in {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: contain;
    object-position: top;
    background: var(--vscode-editor-background, #111);
    pointer-events: none;
  }

  /* Its skeleton stays under what lies over the browser. */
  .view {
    position: relative;
    isolation: isolate;
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  :host([covered]) .view > wdio-devtools-placeholder {
    display: none;
  }
  /* Another browser came to the front, and has no page yet. */
  :host([several]) .view > wdio-devtools-placeholder:not([done]) {
    animation: appear 0.28s;
  }
  @keyframes appear {
    from {
      opacity: 0;
    }
  }

  .iframe-wrapper {
    position: relative;
    flex: 1;
    min-height: 0;
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }

  /* DOM-replay only: centre the viewport-sized sizer; below-the-fold content
     scrolls INSIDE the iframe (native page scrollbar), so the player itself
     never scrolls and no gutter appears beside the page. Not applied to the
     screenshot / screencast branches, which rely on full-width children. */
  .iframe-wrapper--replay {
    align-items: center;
  }

  /* In-flow box sized (inline) to the scaled iframe footprint, giving the
     absolutely-positioned scaled iframe (zero footprint on its own) something
     for the wrapper's align-items to centre. */
  .iframe-sizer {
    position: relative;
    flex: none;
  }

  /* Segmented control like the mockup: the border lives on the group; the
     buttons are borderless pills inside a small inset. */
  .view-toggle {
    display: flex;
    gap: 0;
    flex-shrink: 0;
    padding: 2px;
    border-radius: 9px;
    background: var(--raised);
  }

  .view-toggle button {
    padding: 5px 9px;
    min-width: 72px;
    text-align: center;
    font-size: 11px;
    font-weight: 600;
    font-family: inherit;
    border: none;
    outline: none;
    background: transparent;
    color: var(--vscode-descriptionForeground, #ccc);
    cursor: pointer;
    border-radius: 6px;
    line-height: 1;
    transition:
      background-color 0.18s ease,
      color 0.18s ease;
  }

  .view-toggle button:hover {
    color: var(--vscode-foreground);
  }

  .view-toggle button.active {
    background: var(--accent, #ff7a3c);
    color: var(--accent-foreground, #0d0f12);
  }

  .view-toggle button.active:hover {
    color: var(--accent-foreground, #0d0f12);
  }

  .video-select {
    margin-left: 6px;
  }
  /* kept visible (greyed) in snapshot mode so the toggle cluster doesn't change
     width when switching modes */
  .video-select:disabled {
    opacity: 0.4;
    cursor: default;
  }
`
