import { css } from 'lit'

import {
  STUDIO_INSPECTOR_SHARE,
  STUDIO_INSPECTOR_WIDTH
} from '../controller/constants.js'

/** How a skeleton leaves: about as long as the eye needs to follow it down. */
const HANDOFF = css`0.6s cubic-bezier(0.4, 0, 0.5, 1)`

/** One light that crosses every waiting shape from left to right: fixed to the window, so it is in the same place on all of them. */
export const waitingLight = css`
  :host {
    --waiting-light: linear-gradient(
        100deg,
        transparent 20%,
        var(--sheen) 50%,
        transparent 80%
      )
      0 0 / 55vw 100vh no-repeat fixed;
  }
  @keyframes light-passes {
    from {
      background-position: -55vw 0;
    }
    to {
      background-position: 100vw 0;
    }
  }
`

/** The shapes a skeleton is drawn with, and the words of an empty state. */
export const placeholderStyles = css`
  :host {
    display: block;
    width: 100%;
    height: 100%;
  }
  :host([over]) {
    position: absolute;
    inset: 0;
    z-index: 1;
    pointer-events: none;
    background: var(--skeleton-ground, var(--vscode-editor-background));
  }
  /* Handed over from the top, one shape after another, each in the place of what comes; the rest go on waiting. */
  :host(:is([over], [leaving])) {
    mask: linear-gradient(transparent 33.4%, #000 50%) 0 100% / 100% 300%
      no-repeat;
  }
  :host([over]) {
    transition:
      mask-position ${HANDOFF},
      display ${HANDOFF} allow-discrete;
  }
  :host([done]) {
    display: none;
    mask-position: 0 0;
  }
  :host([leaving]) {
    position: absolute;
    inset: 0;
    z-index: 1000;
    pointer-events: none;
    animation: hand-over ${HANDOFF} forwards;
  }
  @keyframes hand-over {
    to {
      mask-position: 0 0;
    }
  }

  .rows,
  .sheet {
    box-sizing: border-box;
    height: 100%;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .rows {
    gap: 12px;
    padding: 14px 16px;
  }
  .rows .shape {
    flex: none;
    height: 14px;
    border-radius: 5px;
  }

  .sheet {
    align-items: center;
    gap: 14px;
  }
  .sheet .shape {
    flex: none;
    width: min(46%, 380px);
    height: 12px;
  }
  .sheet .bar.shape {
    width: 100%;
    height: 44px;
    margin-bottom: 5%;
    border-radius: 0;
  }
  .sheet .heading.shape {
    width: min(34%, 260px);
    height: 26px;
  }
  .sheet .line.shape {
    width: min(60%, 520px);
    margin-bottom: 18px;
  }
  .sheet .field.shape {
    height: 34px;
  }
  .sheet .button.shape {
    width: 120px;
    height: 34px;
  }

  .studio {
    box-sizing: border-box;
    height: 100%;
    display: flex;
    background: var(--canvas);
  }
  .studio .list {
    flex: 0 0 300px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    box-sizing: border-box;
    padding: 8px 18px;
  }
  .studio .list .shape {
    height: 16px;
  }
  .studio .list .shape:first-child {
    height: 84px;
    margin-bottom: 8px;
  }
  .studio .ground {
    flex: 1;
    display: grid;
    grid-template: 48px minmax(0, 1fr) 132px / minmax(0, 1fr) 68px;
    min-width: 0;
    margin: 0 8px 8px 0;
    border-radius: 12px;
    background: var(--sheet);
    box-shadow: var(--sheet-edge);
  }
  /* A live run: no timeline, and the panel open beside the page. */
  .studio.live .ground {
    grid-template:
      48px minmax(0, 1fr) / minmax(0, 1fr) calc(
        max(${STUDIO_INSPECTOR_WIDTH}px, ${STUDIO_INSPECTOR_SHARE * 100}vw) -
          68px
      )
      68px;
  }
  .studio.live .side {
    border-left: 1px solid var(--hairline);
  }
  .studio.live .rail {
    grid-area: 2 / 3;
  }
  .studio.live .list .shape {
    height: 14px;
  }
  .studio.live .list .shape:first-child {
    height: 32px;
    margin: 6px -4px 12px;
  }
  /* Within the studio itself, whose list and sheet are there already. */
  :host([inside]) .ground {
    margin: 0;
    border-radius: 0;
    box-shadow: none;
  }
  :host([leaving]) .studio {
    background: none;
  }
  :host([leaving]) .studio .list {
    visibility: hidden;
  }
  .studio .top {
    grid-column: 1 / -1;
    display: flex;
    align-items: center;
    padding: 0 14px;
    border-bottom: 1px solid var(--hairline);
  }
  .studio .top .shape {
    width: 240px;
    height: 14px;
  }
  .studio .page {
    display: grid;
    min-width: 0;
    place-items: center;
    padding: 18px 20px 10px;
  }
  .studio .page > * {
    grid-area: 1 / 1;
  }
  .studio .strip {
    margin: 40px 20px 14px;
  }
  .studio .rail {
    grid-area: 2 / 2 / -1;
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 14px 12px;
    border-left: 1px solid var(--hairline);
  }
  .studio .rail .shape {
    height: 38px;
    border-radius: 10px;
  }
  .shape {
    border-radius: 8px;
    background:
      var(--waiting-light),
      color-mix(in srgb, var(--vscode-foreground) 9%, transparent);
    animation: light-passes 1.5s linear infinite;
  }
  /* The words lie on the foot of the page. */
  .studio .page p {
    align-self: end;
    margin-bottom: 14px;
    padding: 4px 12px;
    border-radius: 999px;
    background: var(--vscode-editor-background);
  }
  /* The browser the page will be in: its bar, then the page. */
  .browser {
    box-sizing: border-box;
    width: 100%;
    height: 100%;
    min-height: 0;
    padding-top: 38px;
    border-radius: 12px;
    overflow: hidden;
    background: var(--vscode-editor-background);
  }
  .studio p {
    font-size: 13px;
    color: var(--vscode-descriptionForeground);
  }
  .empty-state {
    box-sizing: border-box;
    height: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 10px;
    padding: 16px;
    text-align: center;
    color: var(--vscode-descriptionForeground, #8b8b96);
  }

  .empty-state-icon {
    font-size: 40px;
    line-height: 1;
    opacity: 0.3;
  }

  .empty-state-text {
    font-size: 14px;
  }

  .empty-state-detail {
    font-size: 12px;
    max-width: 46ch;
    line-height: 1.5;
  }
`
