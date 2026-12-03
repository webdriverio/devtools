/** The start of a row that a retried command or an assertion is folded into: the earliest start either one knew, so the time spent retrying stays on the row. */
export function foldedStartTime(
  first: number | undefined,
  latest: number | undefined
): number | undefined {
  if (first === undefined) {
    return latest
  }
  return latest === undefined ? first : Math.min(first, latest)
}
