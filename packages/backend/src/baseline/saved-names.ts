import type { ActiveRun } from './types.js'

type Nodes = ActiveRun['nodes']

/** The files the run's tests are in: a run that sends no sources still names these. */
export function testFilesOf(nodes: Nodes): string[] {
  const files = new Set<string>()
  for (const { file } of nodes.values()) {
    if (file) {
      files.add(file)
    }
  }
  return [...files]
}

/** Whether the text names a test this way: a quoted title, or a function, class or key of that name. */
const names = (text: string, title: string): boolean =>
  [`'${title}'`, `"${title}"`, `\`${title}\``, `${title}(`, `${title}:`].some(
    (name) => text.includes(name)
  )

/** The tests and suites, by uid, that a saved file named before the save and no longer does. */
export function renamedIn(
  nodes: Nodes,
  before: string | undefined,
  after: string | undefined
): string[] {
  if (before === undefined || after === undefined) {
    return []
  }
  const renamed: string[] = []
  for (const { uid, title } of nodes.values()) {
    // pytest puts a test's parameters after its name.
    const name = title?.replace(/\[[^[\]]*\]$/, '')
    if (name && names(before, name) && !names(after, name)) {
      renamed.push(uid)
    }
  }
  return renamed
}
