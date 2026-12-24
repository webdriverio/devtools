// Where a selected action ran: its spec file, suites, test and step, as the
// tree beside the preview nests it.

import type { CommandLog, TraceActionChild } from '@wdio/devtools-shared'

import type {
  SuiteStatsFragment,
  TestStatsFragment
} from '../../controller/types.js'
import { actionText } from './actionItems/target.js'
import { childrenOf } from './action-tree.js'
import { baseName, isFilePath } from '../sidebar/file-rows.js'
import { rowOfCommand } from '../sidebar/entry-actions.js'
import { getTestEntry } from '../sidebar/test-entry-state.js'

export interface PathPart {
  label: string
  /** A file name or an action, set in the code font. */
  code?: boolean
}

type Fragment = SuiteStatsFragment | TestStatsFragment

/** Titles from a root suite down to the row with this uid, outermost first. */
function titlesTo(
  fragment: Fragment,
  uid: string,
  into: Fragment[] = []
): Fragment[] | undefined {
  const path = [...into, fragment]
  if (fragment.uid === uid) {
    return path
  }
  const suite = fragment as SuiteStatsFragment
  for (const child of [...(suite.tests ?? []), ...(suite.suites ?? [])]) {
    const found = titlesTo(child, uid, path)
    if (found) {
      return found
    }
  }
  return undefined
}

/** The live run's path: spec file, then each suite down to the row the tree lists the command under. */
function suitePath(
  registry: readonly Record<string, SuiteStatsFragment>[],
  command: CommandLog,
  commands: readonly CommandLog[]
): PathPart[] {
  const roots = registry
    .flatMap((chunk) => Object.values(chunk))
    .filter((suite) => !suite.parent)
  const owner = rowOfCommand(
    command,
    roots.map((root) => getTestEntry(root, () => true)),
    commands
  )
  if (!owner) {
    return []
  }
  for (const root of roots) {
    const path = titlesTo(root, owner)
    if (path) {
      // The first path along the way that names a file: a root suite can carry its runner's working folder.
      const file = path
        .flatMap((fragment) => [fragment.file, fragment.featureFile])
        .find(isFilePath)
      // A pytest module suite already carries its file's name, as its tree row does.
      const named = file && baseName(file) !== path[0].title
      return [
        ...(named ? [{ label: baseName(file), code: true }] : []),
        ...path.map((fragment) => ({ label: fragment.title ?? fragment.uid }))
      ]
    }
  }
  return []
}

/** The trace's path: each group above the command, outermost first. */
function groupPath(
  children: readonly TraceActionChild[],
  commandIndex: number
): PathPart[] | undefined {
  for (const child of children) {
    if (!('group' in child)) {
      if (child.commandIndex === commandIndex) {
        return []
      }
      continue
    }
    const below = groupPath(childrenOf(child), commandIndex)
    if (below) {
      return [{ label: child.group.title }, ...below]
    }
  }
  return undefined
}

/** Where `command` ran, ending with the command itself; just the command when nothing places it. */
export function actionPath(
  command: CommandLog,
  run: {
    suites?: readonly Record<string, SuiteStatsFragment>[]
    groups?: readonly TraceActionChild[]
    commands?: readonly CommandLog[]
  }
): PathPart[] {
  const own: PathPart = { label: actionText(command), code: true }
  const index = run.commands?.indexOf(command) ?? -1
  const above =
    run.groups?.length && index >= 0
      ? (groupPath(run.groups, index) ?? [])
      : suitePath(run.suites ?? [], command, run.commands ?? [command])
  return [...above, own]
}
