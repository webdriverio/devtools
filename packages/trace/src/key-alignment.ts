/** Items only one side holds, between two items both hold. */
export interface KeyedHunk<T> {
  /** The item of `a` in the last pair before it, if any. */
  after?: T
  a: T[]
  b: T[]
}

/** A pair both sides hold, or the hunk between two pairs. */
export type KeyedStep<T> = { pair: [T, T] } | { hunk: KeyedHunk<T> }

/** Two sequences lined up by key: the pairs both hold, in order, and the hunks between them. */
export interface KeyedAlignment<T> {
  pairs: [T, T][]
  hunks: KeyedHunk<T>[]
  /** The pairs and hunks in the sequences' order. */
  steps: KeyedStep<T>[]
  /** The differing middle was too large to line up, so it is one hunk and pairs inside it are not found. */
  capped?: true
}

/** The most cells the table lining up the differing middle may take: two bytes each, so 8 MB, tens of milliseconds. */
export const MAX_ALIGN_CELLS = 4_000_000

function collector<T>() {
  const alignment: KeyedAlignment<T> = { pairs: [], hunks: [], steps: [] }
  let hunk: KeyedHunk<T> = { a: [], b: [] }
  const flush = (after?: T) => {
    if (hunk.a.length || hunk.b.length) {
      alignment.hunks.push(hunk)
      alignment.steps.push({ hunk })
    }
    hunk = { ...(after === undefined ? {} : { after }), a: [], b: [] }
  }
  return {
    alignment,
    flush,
    pair(x: T, y: T) {
      flush(x)
      alignment.pairs.push([x, y])
      alignment.steps.push({ pair: [x, y] })
    },
    only: (side: 'a' | 'b', item: T) => hunk[side].push(item)
  }
}

// The common start pairs without a table, and the common end only past the cap, since trimming it regroups repeated keys; so identical runs, or runs alike up to a failure, line up in linear time.
export function alignByKey<T>(
  a: readonly T[],
  b: readonly T[],
  keyOf: (item: T) => string
): KeyedAlignment<T> {
  const keysA = a.map(keyOf)
  const keysB = b.map(keyOf)
  let start = 0
  while (
    start < a.length &&
    start < b.length &&
    keysA[start] === keysB[start]
  ) {
    start++
  }
  let endA = a.length
  let endB = b.length
  const tooLarge = () =>
    endA > start &&
    endB > start &&
    (endA - start + 1) * (endB - start + 1) > MAX_ALIGN_CELLS
  if (tooLarge()) {
    while (
      endA > start &&
      endB > start &&
      keysA[endA - 1] === keysB[endB - 1]
    ) {
      endA--
      endB--
    }
  }
  const capped = tooLarge()
  const out = collector<T>()
  for (let i = 0; i < start; i++) {
    out.pair(a[i], b[i])
  }
  if (capped || endA === start || endB === start) {
    a.slice(start, endA).forEach((item) => out.only('a', item))
    b.slice(start, endB).forEach((item) => out.only('b', item))
  } else {
    alignMiddle(out, [a, keysA, start, endA], [b, keysB, start, endB])
  }
  for (let i = 0; endA + i < a.length; i++) {
    out.pair(a[endA + i], b[endB + i])
  }
  out.flush()
  return capped ? { ...out.alignment, capped: true } : out.alignment
}

type Span<T> = [items: readonly T[], keys: string[], from: number, to: number]

// A longest common subsequence, so one missing or extra item is one hunk and every item after it still pairs.
function alignMiddle<T>(
  out: ReturnType<typeof collector<T>>,
  [a, keysA, fromA, toA]: Span<T>,
  [b, keysB, fromB, toB]: Span<T>
): void {
  const common = commonLengths(keysA.slice(fromA, toA), keysB.slice(fromB, toB))
  let i = 0
  let j = 0
  const n = toA - fromA
  const m = toB - fromB
  while (i < n || j < m) {
    if (i < n && j < m && keysA[fromA + i] === keysB[fromB + j]) {
      out.pair(a[fromA + i++], b[fromB + j++])
    } else if (j >= m || (i < n && common[i + 1][j] >= common[i][j + 1])) {
      out.only('a', a[fromA + i++])
    } else {
      out.only('b', b[fromB + j++])
    }
  }
}

// Under the cell cap one side holds fewer than 2000 items, so every length fits 16 bits.
function commonLengths(a: string[], b: string[]): Uint16Array[] {
  const table = Array.from(
    { length: a.length + 1 },
    () => new Uint16Array(b.length + 1)
  )
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i][j] =
        a[i] === b[j]
          ? table[i + 1][j + 1] + 1
          : Math.max(table[i + 1][j], table[i][j + 1])
    }
  }
  return table
}
