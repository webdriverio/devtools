/** Whether a value read from a zip is an object whose keys can be read; an array counts. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** Whether a value read from a zip is an object and not an array. */
export function isPlainRecord(
  value: unknown
): value is Record<string, unknown> {
  return isRecord(value) && !Array.isArray(value)
}
