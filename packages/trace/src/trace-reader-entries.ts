// Where a zip stores what its events name. Writers, and versions of one writer, lay a zip out differently: a
// reference resolves by every layout seen rather than by one, so a zip from another writer reads like ours.

import { TRACE_ZIP_ENTRIES } from '@wdio/devtools-shared'

const RESOURCES_PREFIX = `${TRACE_ZIP_ENTRIES.resourcesDir}/`
const SNAPSHOT_TEXT_SUFFIX = '-snapshot.txt'

/** A stored source's entry: `resources/src@<sha1>.<ext>` (this writer, and other writers' older versions) or `src/<sha1>.<ext>`, the sha1 being of the source's path. */
const SOURCE_ENTRY = /^(?:resources\/src@|src\/)([0-9a-f]+)(?:\.[^/]*)?$/

/** The entry a stored-resource reference names: the reference itself (a writer that names entries by path, such as `screencast/<frame>.jpeg`) or a resource under `resources/` (one that names them by hash), each with any of `suffixes`. */
export function storedEntry(
  names: ReadonlySet<string>,
  ref: string | undefined,
  suffixes: readonly string[] = ['']
): string | undefined {
  if (!ref) {
    return undefined
  }
  return [ref, `${RESOURCES_PREFIX}${ref}`]
    .flatMap((base) => suffixes.map((suffix) => `${base}${suffix}`))
    .find((name) => names.has(name))
}

/** The sha1 of the path whose source an entry stores, or undefined for an entry that stores no source. */
export function storedSourceHash(name: string): string | undefined {
  return SOURCE_ENTRY.exec(name)?.[1]
}

/** Whether an entry is read when the trace opens: every top-level entry (event streams, indexes, the transcript), stored sources and a11y text. An entry in a folder besides those (an image, a body, a page resource, an attachment) is read only when it is shown. */
export function isEagerEntry(name: string): boolean {
  if (!name.includes('/')) {
    return true
  }
  return (
    storedSourceHash(name) !== undefined ||
    (name.startsWith(RESOURCES_PREFIX) && name.endsWith(SNAPSHOT_TEXT_SUFFIX))
  )
}
