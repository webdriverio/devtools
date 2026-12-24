import type { DevtoolsBrowser } from './snapshot.js'

/** A page whose styles never come is shown without them after this long. */
const PATIENCE_MS = 1500

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))

/** Waits until the replayed page has its stylesheets: until then the picture it takes the place of looks more like it. */
export async function pageStyled(
  browser: DevtoolsBrowser | null,
  patience = PATIENCE_MS
): Promise<void> {
  const until = performance.now() + patience
  await browser?.updateComplete
  // The replay fills its frame a moment after it is asked to.
  await frame()
  await frame()
  while (performance.now() < until) {
    const page = browser?.iframe?.contentDocument
    const sheets = page?.querySelectorAll<HTMLLinkElement>(
      'link[rel~="stylesheet"][href]:not([disabled])'
    )
    if (
      !browser?.iframe ||
      (sheets && [...sheets].every(({ sheet }) => sheet))
    ) {
      return
    }
    await frame()
  }
}
