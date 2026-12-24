/** Centres an element of the replayed page in it. `scrollIntoView` would scroll everything around the page's frame too. */
export function centreInPage(el: Element): void {
  const { scrollingElement } = el.ownerDocument
  for (let box = el.parentElement; box; box = box.parentElement) {
    const at = el.getBoundingClientRect()
    // The page itself scrolls in its window, not in its own box.
    const { left, top } =
      box === scrollingElement
        ? { left: 0, top: 0 }
        : box.getBoundingClientRect()
    box.scrollBy({
      left: at.left + at.width / 2 - left - box.clientWidth / 2,
      top: at.top + at.height / 2 - top - box.clientHeight / 2,
      behavior: 'instant'
    })
  }
}
