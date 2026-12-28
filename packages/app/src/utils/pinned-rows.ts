// Which tree rows are pinned over a scrolled list: the rows that hold what is in
// view, outermost first, so the list always says whose rows the reader sees.

/** A collapsible tree row: its whole box (row and children) and its own row's top, in viewport px. */
export interface PinCandidate {
  top: number
  bottom: number
  rowTop: number
  depth: number
}

/** Iterated because each pinned row pushes the probe for the next one down a slot. */
export function pinnedChain<T extends PinCandidate>(
  candidates: readonly T[],
  viewTop: number,
  rowHeight: number,
  max: number
): T[] {
  let chain: T[] = []
  for (let round = 0; round <= max + 1; round++) {
    const probe = viewTop + Math.min(chain.length, max) * rowHeight
    const next = candidates
      .filter((c) => c.top <= probe && probe < c.bottom)
      .sort((a, b) => a.depth - b.depth)
      .filter(
        (c, slot) => c.rowTop < viewTop + Math.min(slot, max - 1) * rowHeight
      )
    if (next.length === chain.length && next.every((c, i) => c === chain[i])) {
      break
    }
    chain = next
  }
  return chain
}

/** A chain longer than `max` keeps its inner rows and folds the outer ones into the first slot. */
export function foldChain<T>(
  chain: readonly T[],
  max: number
): { folded: T[]; rest: T[] } {
  const cut = chain.length > max ? chain.length - max + 1 : 0
  return { folded: chain.slice(0, cut), rest: chain.slice(cut) }
}
