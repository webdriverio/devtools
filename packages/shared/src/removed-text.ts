/** How the collector lists a removed comment, which has no ref; a removed text is null. A trace written before this told them apart lists both as null. */
export const REMOVED_COMMENT = ''

/** Which of a replayed parent's texts a removed node without a ref was, or -1. Comments are captured as empty texts, so that the places of the texts beside them stay right. */
export function removedTextIndex(
  texts: readonly string[],
  removed: string | null
): number {
  if (removed === REMOVED_COMMENT) {
    return texts.indexOf('')
  }
  const at = texts.findIndex((text) => text !== '')
  return at === -1 && texts.length ? 0 : at
}
