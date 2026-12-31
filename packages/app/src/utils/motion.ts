/** How long what moves takes to its new place. */
export const MOVE_MS = 280
/** As `--ease-out`, which a script's animation cannot take. */
const EASE_OUT = 'cubic-bezier(0.2, 0.8, 0.2, 1)'

/** Motion is not wanted. */
export const still = (): boolean =>
  matchMedia('(prefers-reduced-motion: reduce)').matches

/** Fades `element` out, and leaves it so. */
export async function fade(element?: globalThis.Element | null): Promise<void> {
  if (element && !still()) {
    // Rejected when it is taken away meanwhile, which is no failure.
    await element
      .animate(
        { opacity: [1, 0] },
        { duration: MOVE_MS, easing: 'ease', fill: 'forwards' }
      )
      .finished.catch(() => {})
  }
}

/** Has `element` glide from `before` it was moved, by its top and width, to where it is now. */
export function glide(
  element: HTMLElement,
  before: { top: number; width: number }
): void {
  const { offsetTop, offsetWidth } = element
  const by = before.top - offsetTop
  if (still() || !offsetWidth || !by) {
    return
  }
  // From where an unfinished glide has got to.
  const now = new DOMMatrix(getComputedStyle(element).transform)
  element.getAnimations().forEach((animation) => {
    if (animation.id === 'glide') {
      animation.cancel()
    }
  })
  element.animate(
    {
      transformOrigin: ['top', 'top'],
      transform: [
        `translateY(${by + now.m42}px) scale(${(before.width / offsetWidth) * now.a})`,
        'none'
      ]
    },
    { id: 'glide', duration: MOVE_MS, easing: EASE_OUT }
  )
}
