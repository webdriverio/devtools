// The tree's top level: one row per spec file, holding that file's root suites.

import type { TestEntry } from './types.js'

export interface FileRow {
  entry: TestEntry
  /** Shown as a spec file: its icon and its name in the code font. */
  file: boolean
  /** A row of its own that only groups the file's suites, so it runs nothing itself. */
  grouping: boolean
}

const FILE_UID = 'file:'

export const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path

/** Whether a path names a file rather than a folder: an adapter can report its working folder for a root suite. */
export const isFilePath = (path: string | undefined): path is string =>
  Boolean(path && /\.[^.\\/]+$/.test(baseName(path)))

/** The spec file a root suite comes from: its own path when that is a file, else the first file found below it. */
export function rootSpecFile(entry: TestEntry): string | undefined {
  for (const path of [entry.specFile, entry.featureFile]) {
    if (isFilePath(path)) {
      return path
    }
  }
  for (const child of entry.children) {
    const found = rootSpecFile(child)
    if (found) {
      return found
    }
  }
  return undefined
}

/** A file's state from its suites': failed or running if any is, passed once all have, else not run. */
function stateOf(children: readonly TestEntry[]): string {
  const states = children.map((child) => child.state)
  for (const state of ['failed', 'running']) {
    if (states.includes(state)) {
      return state
    }
  }
  if (states.every((state) => state === 'skipped')) {
    return 'skipped'
  }
  return states.every((state) => state === 'passed' || state === 'skipped')
    ? 'passed'
    : 'pending'
}

/** A pytest module suite already carries its file's name, so it is the file's row rather than naming the file twice. */
export function fileRows(roots: readonly TestEntry[]): FileRow[] {
  const byFile = new Map<string, TestEntry[]>()
  const rows: (FileRow | string)[] = []
  for (const root of roots) {
    const file = rootSpecFile(root)
    if (!file) {
      rows.push({ entry: root, file: false, grouping: false })
      continue
    }
    if (!byFile.has(file)) {
      byFile.set(file, [])
      rows.push(file)
    }
    byFile.get(file)?.push(root)
  }
  return rows.map((row) => {
    if (typeof row !== 'string') {
      return row
    }
    const children = byFile.get(row) ?? []
    const name = baseName(row)
    if (children.length === 1 && children[0].label === name) {
      return { entry: children[0], file: true, grouping: false }
    }
    const start = Math.min(
      ...children.map((c) => c.start ?? Number.POSITIVE_INFINITY)
    )
    const ends = children.map((c) => c.end)
    return {
      file: true,
      grouping: true,
      entry: {
        uid: `${FILE_UID}${row}`,
        label: name,
        type: 'suite',
        suiteType: 'file',
        specFile: row,
        state: stateOf(children),
        start: Number.isFinite(start) ? start : undefined,
        end: ends.every((end) => end !== undefined)
          ? Math.max(...(ends as number[]))
          : undefined,
        children
      }
    }
  })
}
