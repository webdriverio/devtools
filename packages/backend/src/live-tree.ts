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

/** The failure of a scenario, which a runner reports on its step. */
function failureIn(
  node: TimeWindowNode,
  nodes: ActiveRun['nodes']
): Pick<TimeWindowNode, 'state' | 'error'> | undefined {
  const failed = childrenOf(node, nodes).find(({ state }) => state === 'failed')
  return failed && { state: failed.state, error: failed.error }
}

/** `nodes` with a test for each id the rows group by and the tree does not list as one, so a trace names a scenario and its steps by their titles. */
export function namedForRows(
  { commands, nodes }: Readonly<Tree>,
  nodeOf: (row: CommandLog) => TimeWindowNode | undefined
): ActiveRun['nodes'] {
  const parents = parentsOf(nodes)
  const named = new Map(nodes)
  const name = (uid: string | undefined, node: TimeWindowNode | undefined) => {
    if (uid && node && named.get(uid)?.kind !== 'test') {
      named.set(uid, { ...node, ...failureIn(node, nodes), uid, kind: 'test' })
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
