/**
 * Attribute captured commands to a test/suite node for Preserve & Rerun.
 *
 * Adapters can't always tag a command with the right `testUid` — Nightwatch's
 * before/after hooks fire once per spec file, so every test after the first in
 * a multi-test file inherits the first test's uid. Source location is reliable
 * instead: a command's call site (`callSource` line) sits inside exactly one
 * `it()` block. Commands issued indirectly (e.g. an assertion's internal
 * `getText`) have no resolvable call site and fall back to the node's time
 * window, which keeps them with the test they ran in.
 *
 * Pure functions over the accumulator's node map + command list, so the
 * attribution can be unit-tested without the store.
 */
import {
  besideWorkersOf,
  FEATURE_FILE_RE,
  workerOf
} from '@wdio/devtools-shared'

import type { CommandLogLike, TimeWindowNode } from './types.js'

type SourceRange = { file: string; start: number; end: number }
type TimeWindow = { start: number; end: number }
type NodeMap = Map<string, TimeWindowNode>
type Location = { file: string; line: number }

/** Split a `callSource` (`file:line` or `file:line:col`) into file + line. */
export function lineOf(
  callSource?: string
): { file: string; line: number } | undefined {
  if (!callSource) {
    return undefined
  }
  const m = callSource.match(/:(\d+)(?::\d+)?$/)
  if (!m || m.index === undefined) {
    return undefined
  }
  return { file: callSource.slice(0, m.index), line: Number(m[1]) }
}

/** Sorted declaration lines of every test node in `file` — bounds each test's
 *  source range at the next test's line. */
function testLinesInFile(nodes: NodeMap, file: string): number[] {
  const lines = new Set<number>()
  for (const n of nodes.values()) {
    if (n.kind !== 'test') {
      continue
    }
    const loc = lineOf(n.callSource)
    if (loc && loc.file === file) {
      lines.add(loc.line)
    }
  }
  return [...lines].sort((a, b) => a - b)
}

/** Source range [it()-line, next-test-line) for a single test node. */
function rangeOf(
  node: TimeWindowNode,
  nodes: NodeMap
): SourceRange | undefined {
  const loc = lineOf(node.callSource)
  if (!loc) {
    return undefined
  }
  const next = testLinesInFile(nodes, loc.file).find((l) => l > loc.line)
  return {
    file: loc.file,
    start: loc.line,
    end: next ?? Number.POSITIVE_INFINITY
  }
}

/** Every test node in a subtree (itself + descendants). */
function testsInSubtree(
  node: TimeWindowNode,
  nodes: NodeMap
): TimeWindowNode[] {
  const tests: TimeWindowNode[] = []
  const visit = (n: TimeWindowNode) => {
    if (n.kind === 'test') {
      tests.push(n)
    }
    for (const childUid of n.childUids) {
      const child = nodes.get(childUid)
      if (child) {
        visit(child)
      }
    }
  }
  visit(node)
  return tests
}

function rangesOf(tests: TimeWindowNode[], nodes: NodeMap): SourceRange[] {
  return tests.flatMap((test) => rangeOf(test, nodes) ?? [])
}

/** Source ranges of every test node in the run — used to tell when a command
 *  belongs to *some other* test (so it must be excluded from this node). */
function allTestRanges(nodes: NodeMap): SourceRange[] {
  return rangesOf(
    [...nodes.values()].filter((n) => n.kind === 'test'),
    nodes
  )
}

/** The test outside `tests` a command is tagged with. A tag of a test that had already ended is a stale one. */
function otherTestOf(
  command: CommandLogLike,
  tests: TimeWindowNode[],
  nodes: NodeMap
): TimeWindowNode | undefined {
  const tagged =
    command.testUid === undefined ? undefined : nodes.get(command.testUid)
  if (tagged?.kind !== 'test' || tests.includes(tagged)) {
    return undefined
  }
  const stale = tagged.end !== undefined && command.timestamp > tagged.end
  return stale ? undefined : tagged
}

/** The Cucumber scenario a command is tagged with. Scenarios share their step definitions' source lines, so the tag alone tells whose it is. */
function scenarioOf(
  command: CommandLogLike,
  nodes: NodeMap
): TimeWindowNode | undefined {
  const tagged =
    command.testUid === undefined ? undefined : nodes.get(command.testUid)
  return tagged?.kind === 'suite' &&
    FEATURE_FILE_RE.test(tagged.featureFile ?? tagged.file ?? '')
    ? tagged
    : undefined
}

function holds(node: TimeWindowNode, uid: string, nodes: NodeMap): boolean {
  return (
    node.uid === uid ||
    node.childUids.some((child) => {
      const found = nodes.get(child)
      return found !== undefined && holds(found, uid, nodes)
    })
  )
}

/** The cases of a parametrized test share their source lines, so only the tag tells whose a command is. */
function isAnotherCases(
  command: CommandLogLike,
  tests: TimeWindowNode[],
  nodes: NodeMap
): boolean {
  const source = otherTestOf(command, tests, nodes)?.callSource
  return Boolean(source) && tests.some((test) => test.callSource === source)
}

function inRanges(
  loc: { file: string; line: number } | undefined,
  ranges: SourceRange[]
): boolean {
  return (
    loc !== undefined &&
    ranges.some(
      (r) => r.file === loc.file && loc.line >= r.start && loc.line < r.end
    )
  )
}

/**
 * Effective call site per command (parallel to `commands`). Commands with no
 * resolvable call site of their own — Nightwatch assertions like
 * `assert.titleContains`/`assert.visible` surface as `title`/`isVisible` with
 * `callSource: unknown:0` — inherit the most recent command that had one. They
 * run in the same test immediately after it, so the preceding call site is the
 * correct owner (the time window can't separate sibling tests in one file).
 */
function effectiveLocations(
  commands: CommandLogLike[]
): (Location | undefined)[] {
  // Per worker: parallel ones' commands arrive interleaved.
  const last = new Map<number | undefined, Location>()
  return commands.map((c) => {
    const worker = workerOf(c)
    const loc = lineOf(c.callSource)
    // `unknown:0` parses to line 0 — treat it (and any non-positive line) as
    // no call site, so it inherits the preceding command's instead.
    const resolved = loc && loc.line > 0 ? loc : undefined
    if (resolved) {
      last.set(worker, resolved)
    }
    return resolved ?? last.get(worker)
  })
}

/**
 * Commands belonging to `node`:
 *   - tagged as a Cucumber scenario → include when `node` holds it, or is a
 *     step of it that was running;
 *   - (effective) call site inside this test's source range → include, unless
 *     it is tagged as another case of the same parametrized test;
 *   - call site inside a *different* test's range → exclude;
 *   - in no known test's range (no call site, a page object, a test titled by a
 *     template) → include when it falls in the node's time window, unless it is
 *     tagged as another test or came from another parallel worker.
 */
export function commandsForNode(
  node: TimeWindowNode,
  nodes: NodeMap,
  commands: CommandLogLike[],
  nodeWindow: TimeWindow | undefined
): CommandLogLike[] {
  const tests = testsInSubtree(node, nodes)
  const nodeRanges = rangesOf(tests, nodes)
  const allRanges = allTestRanges(nodes)
  const locations = effectiveLocations(commands)
  const uids = new Set(tests.map((test) => test.uid))
  const besideOwn = besideWorkersOf(
    commands.filter((c) => c.testUid !== undefined && uids.has(c.testUid))
  )
  const inWindow = (t: number | undefined) =>
    nodeWindow !== undefined &&
    t !== undefined &&
    t >= nodeWindow.start &&
    t <= nodeWindow.end
  return commands.filter((c, i) => {
    const scenario = scenarioOf(c, nodes)
    if (scenario) {
      return (
        holds(node, scenario.uid, nodes) ||
        (holds(scenario, node.uid, nodes) && inWindow(c.timestamp))
      )
    }
    const loc = locations[i]
    if (inRanges(loc, nodeRanges)) {
      return !isAnotherCases(c, tests, nodes)
    }
    if (inRanges(loc, allRanges)) {
      return false
    }
    return (
      inWindow(c.timestamp) && besideOwn(c) && !otherTestOf(c, tests, nodes)
    )
  })
}

/** A test's previous attempt's commands that its tag missed: run inside that attempt's window, with an (effective) call site in the test's own source lines. */
export function previousAttemptCommands(
  node: TimeWindowNode,
  nodes: NodeMap,
  commands: CommandLogLike[],
  attempt: TimeWindow
): Set<CommandLogLike> {
  const tests = testsInSubtree(node, nodes)
  const ranges = rangesOf(tests, nodes)
  const locations = effectiveLocations(commands)
  return new Set(
    commands.filter(
      (c, i) =>
        c.timestamp >= attempt.start &&
        c.timestamp <= attempt.end &&
        inRanges(locations[i], ranges) &&
        !isAnotherCases(c, tests, nodes) &&
        holds(scenarioOf(c, nodes) ?? node, node.uid, nodes)
    )
  )
}
