// How a removed node without a ref is listed: a text is null, a comment and an empty text have a name of their own. A trace written before these were told apart lists all of them as null.
export const REMOVED_COMMENT = ''
export const REMOVED_EMPTY_TEXT = '#text'

/** Whether an entry of `removedNodes` names no element, but a text or a comment to find among its parent's texts. */
export function isRemovedText(removed: string | null): boolean {
  return !removed || removed === REMOVED_EMPTY_TEXT
}

/** Which of a replayed parent's texts a removed node without a ref was, or -1. Comments are captured as empty texts, so that the places of the texts beside them stay right. */
export function removedTextIndex(
  texts: readonly string[],
  removed: string | null
): number {
  const empty = texts.indexOf('')
  if (removed === REMOVED_COMMENT) {
    return empty
  }
  // One emptied as it was removed is still replayed with what it held.
  if (removed === REMOVED_EMPTY_TEXT && empty !== -1) {
    return empty
  }
  const at = texts.findIndex((text) => text !== '')
  return at === -1 ? empty : at
}
