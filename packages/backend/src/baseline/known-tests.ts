import type { ActiveRun, TimeWindowNode } from './types.js'

/** How many tests the run's files hold, as far as it has reported them, by the file each outermost suite names. */
export function testsByFile(nodes: ActiveRun['nodes']): Record<string, number> {
  const testsIn = ({ kind, childUids }: TimeWindowNode): number =>
    childUids.reduce(
      (sum, uid) => {
        const child = nodes.get(uid)
        return child ? sum + testsIn(child) : sum
      },
      kind === 'test' ? 1 : 0
    )
  const inside = new Set([...nodes.values()].flatMap((node) => node.childUids))
  const files: Record<string, number> = {}
  for (const node of nodes.values()) {
    if (!inside.has(node.uid)) {
      // No file is '' for the dashboard too.
      const file = node.file ?? ''
      files[file] = (files[file] ?? 0) + testsIn(node)
    }
  }
  return files
}
