import { MAX_LIST_TEXT_CHARS } from './constants.js'
import type { ComparedSide, TraceDivergence } from './types.js'

const LISTS = [
  ['console', 'omittedConsole'],
  ['network', 'omittedNetwork']
] as const

type List = (typeof LISTS)[number]

// What a field adds to an object that already holds one: its comma, key, colon and value.
const fieldChars = (key: string, value: unknown) =>
  value === undefined
    ? 0
    : JSON.stringify(key).length + JSON.stringify(value).length + 2

function longestList(
  sides: readonly ComparedSide[]
): [ComparedSide, List, number] | undefined {
  let longest: [ComparedSide, List, number] | undefined
  sides.forEach((side, at) => {
    for (const list of LISTS) {
      if (side[list[0]].length > (longest?.[0][longest[1][0]].length ?? 0)) {
        longest = [side, list, at]
      }
    }
  })
  return longest
}

/** Drops the last entry of the longest list on either side, counting each, until `over` characters are saved or every list is empty; each entry is measured once. Returns the characters still over. */
export function shedEntries(sides: readonly ComparedSide[], over: number) {
  const costs = sides.map((side) => ({
    console: side.console.map((entry) => JSON.stringify(entry).length),
    network: side.network.map((entry) => JSON.stringify(entry).length)
  }))
  let left = over
  while (left > 0) {
    const longest = longestList(sides)
    if (!longest) {
      break
    }
    const [side, [items, omitted], at] = longest
    side[items].pop()
    const before = fieldChars(omitted, side[omitted])
    side[omitted] = (side[omitted] ?? 0) + 1
    const separator = side[items].length ? 1 : 0
    left -= costs[at][items].pop()! + separator
    left += fieldChars(omitted, side[omitted]) - before
    if (!side.network.length && side.origin !== undefined) {
      left -= fieldChars('origin', side.origin)
      delete side.origin
    }
  }
  return left
}

/** The divergence with the widest cut of its actions' text that fits `budget`; undefined when even the narrowest does not. Each action cuts several fields to one length, so the length is searched for rather than lowered by the overrun. */
export function widestFitting(
  cut: (text: number) => TraceDivergence,
  budget: number
): TraceDivergence | undefined {
  const fits = (text: number) => JSON.stringify(cut(text)).length <= budget
  let low = 1
  let high = MAX_LIST_TEXT_CHARS
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (fits(mid)) {
      low = mid
    } else {
      high = mid - 1
    }
  }
  return fits(low) ? cut(low) : undefined
}
