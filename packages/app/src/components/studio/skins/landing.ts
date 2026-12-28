import { css } from 'lit'

/** The first screen of the hosted player: the empty sheet, lit from above, and the one thing to do on it. */
export const landingSkin = css`
  :host {
    box-sizing: border-box;
    height: calc(100% - var(--header-height));
    padding: 0 8px 8px;
  }
  :host .landing {
    position: relative;
    gap: 14px;
    border-radius: 12px;
    overflow: hidden;
    isolation: isolate;
    background:
      radial-gradient(
        46% 60% at 50% 0,
        color-mix(in srgb, var(--accent) 12%, transparent),
        transparent
      ),
      var(--sheet);
    box-shadow: var(--sheet-edge);
  }
  /* Magic UI's dot pattern (MIT). */
  :host .landing::before {
    content: '';
    position: absolute;
    inset: 0;
    z-index: -1;
    background: radial-gradient(var(--dots) 1px, transparent 1.2px) center /
      18px 18px;
    mask: radial-gradient(ellipse at center, #000 20%, transparent 72%);
  }
  :host img {
    width: 76px;
  }
  :host h2 {
    font-size: 26px;
    font-weight: 600;
    letter-spacing: -0.024em;
  }
  :host .drop {
    margin: 10px 0 6px;
    padding: 34px 56px;
    border: 0;
    border-radius: 14px;
    background: var(--float);
    box-shadow: var(--lift);
    transition: box-shadow 0.18s ease-out;
  }
  :host .drop.dragging {
    box-shadow:
      inset 0 0 0 2px var(--accent),
      var(--lift);
  }
  :host .drop p {
    font-size: 14px;
  }
  :host wdio-devtools-progress-button {
    --button-fill: var(--main);
    --button-hover: var(--main-hover);
    --button-ink: var(--main-foreground);
    --button-radius: 9px;
    font-weight: 550;
  }
  :host .muted {
    font-size: 12.5px;
    line-height: 1.6;
  }
`
