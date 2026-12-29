/**
 * A live run's test tree with the rows of each entry. Under Cucumber a row
 * names its scenario, by an id of the adapter's own in WebdriverIO, while the
 * tree lists steps, so rows are placed by the rule the dashboard's tree uses.
 */

import {
  indexRows,
  ownerResolver,
  rowFailure,
  workerOf,
  type CommandLog,
  type TreeRow
} from '@wdio/devtools-shared'

import type { ActiveRun, TimeWindowNode } from './baseline/types.js'

type Tree = Pick<ActiveRun, 'commands' | 'nodes'>

export function parentsOf(nodes: ActiveRun['nodes']): Map<string, string> {
  const parents = new Map<string, string>()
  for (const node of nodes.values()) {
    node.childUids.forEach((child) => parents.set(child, node.uid))
  }
  return parents
}

function childrenOf(node: TimeWindowNode, nodes: ActiveRun['nodes']) {
  return node.childUids.flatMap((uid) => nodes.get(uid) ?? [])
}

/** The node each row is listed under; undefined for a row outside every test. */
export function rowNodes({
  commands,
  nodes
}: Readonly<Tree>): (row: CommandLog) => TimeWindowNode | undefined {
  const parents = parentsOf(nodes)
  const treeRow = (node: TimeWindowNode): TreeRow => ({
    uid: node.uid,
    start: node.start,
    end: node.end,
    worker: workerOf(node),
    children: childrenOf(node, nodes).map(treeRow)
  })
  const roots = [...nodes.values()].filter(({ uid }) => !parents.has(uid))
  const ownerOf = ownerResolver(indexRows(roots.map(treeRow)), [...commands])
  return (row) => nodes.get(ownerOf(row) ?? '')
}

/** How a scenario ended, by its steps in `shown`: a runner reports a failure on the step. Undefined for what the node says itself. */
function outcomeOf(
  node: TimeWindowNode,
  nodes: ActiveRun['nodes'],
  shown: ReadonlySet<TimeWindowNode>
): Pick<TimeWindowNode, 'state' | 'error'> | undefined {
  const steps = childrenOf(node, nodes).filter((step) => shown.has(step))
  const told = steps.find(({ state }) => state === 'failed')
  if (told) {
    return { state: told.state, error: told.error }
  }
  // Only some of its steps are shown, so a failure of the others is not told.
  return shown.has(node)
    ? undefined
    : { state: steps[0]?.state, error: undefined }
}

/** `nodes` with a test for each id the rows group by and the tree does not list as one, so a trace names a scenario and its steps by their titles. `shown` holds the nodes a trace of a part of the run is about. */
export function namedForRows(
  { commands, nodes }: Readonly<Tree>,
  nodeOf: (row: CommandLog) => TimeWindowNode | undefined,
  shown: ReadonlySet<TimeWindowNode> = new Set(nodes.values())
): ActiveRun['nodes'] {
  const parents = parentsOf(nodes)
  const named = new Map(nodes)
  const name = (uid: string | undefined, node: TimeWindowNode | undefined) => {
    if (uid && node && named.get(uid)?.kind !== 'test') {
      named.set(uid, {
        ...node,
        ...outcomeOf(node, nodes, shown),
        uid,
        kind: 'test'
      })
    }
  }
  for (const row of commands) {
    const node = nodeOf(row)
    const isStep = node?.kind === 'test' && node.uid !== row.testUid
    name(row.testUid, isStep ? nodes.get(parents.get(node.uid) ?? '') : node)
    name(row.stepUid, isStep ? node : undefined)
    const toldByRows = row.stepUid
      ? row.stepUid !== node?.uid
      : rowFailure(row) !== undefined
    if (isStep && toldByRows) {
      // Its rows tell of it under another name, so it would read as one more failure.
      named.delete(node.uid)
    }
  }
  return named
}
