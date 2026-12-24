import type { TestEntry, TestRunDetail } from './types.js'

/** The entry with this uid anywhere in the tree, the filter notwithstanding. */
export function findEntry(
  entries: readonly TestEntry[],
  uid: string
): TestEntry | undefined {
  for (const entry of entries) {
    if (entry.uid === uid) {
      return entry
    }
    const child = findEntry(entry.children ?? [], uid)
    if (child) {
      return child
    }
  }
  return undefined
}

/** The deepest running entry (a running step or test), so the highlight tracks the most specific row in progress, not its suite. */
export function findRunningUid(
  entries: readonly TestEntry[]
): string | undefined {
  for (const entry of entries) {
    const child = findRunningUid(entry.children ?? [])
    if (child) {
      return child
    }
    if (entry.state === 'running') {
      return entry.uid
    }
  }
  return undefined
}

/** What launching this entry sends, as its own row's run button would. */
export function runDetailOf(entry: TestEntry): TestRunDetail {
  return {
    uid: entry.uid,
    entryType: entry.type,
    specFile: entry.specFile,
    fullTitle: entry.fullTitle,
    label: entry.label,
    callSource: entry.callSource,
    featureFile: entry.featureFile,
    featureLine: entry.featureLine,
    suiteType: entry.suiteType
  }
}

export { specFileOf } from '@wdio/devtools-shared'
