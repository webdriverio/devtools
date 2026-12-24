import { css, html } from 'lit'

/** The length of the arc that turns when how much is done is not known. */
const WAITING_ARC = 28

export const runRingStyles = css`
  .run-ring {
    grid-area: 1 / 1;
    width: 18px;
    height: 18px;
    fill: none;
    stroke-width: 2;
    stroke: var(--vscode-charts-blue);
    transform: rotate(-90deg);
    animation: ring-in 200ms var(--ease-out);
  }
  .run-ring circle {
    stroke-linecap: round;
    transition: stroke-dasharray 400ms var(--ease-out);
  }
  .run-ring .track {
    stroke: color-mix(in srgb, var(--vscode-charts-blue) 25%, transparent);
  }
  .run-ring.waiting {
    animation: ring-turn 900ms linear infinite;
  }
  @keyframes ring-in {
    from {
      opacity: 0;
      transform: rotate(-90deg) scale(0.4);
    }
  }
  @keyframes ring-turn {
    from {
      transform: rotate(0);
    }
    to {
      transform: rotate(360deg);
    }
  }
  .stop-icon {
    grid-area: 1 / 1;
    width: 9px;
    height: 9px;
  }
`

/** A ring around a stop button: how much of the run is done, 0 to 1, or a turning arc when that is not known. */
export function renderRunRing(progress?: number) {
  const waiting = progress === undefined
  return html`<svg
    class="run-ring ${waiting ? 'waiting' : ''}"
    viewBox="0 0 20 20"
    aria-hidden="true"
  >
    <circle class="track" cx="10" cy="10" r="8.5"></circle>
    <circle
      cx="10"
      cy="10"
      r="8.5"
      pathLength="100"
      stroke-dasharray="${waiting ? WAITING_ARC : progress * 100} 100"
    ></circle>
  </svg>`
}
