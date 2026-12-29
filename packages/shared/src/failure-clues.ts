import { LOG_SOURCES } from './console.js'
import { effectiveFailure, retriedRows } from './command-failure.js'
import {
  isPageChange,
  pathOf,
  REDIRECT_WITHIN_MS,
  startOf
} from './failure-clue-links.js'
import {
  failedRequestClues,
  isOwnSite,
  isPageLoad,
  loadingClues,
  messageClues,
  pageErrorClues,
  pendingRequestClues
} from './failure-clue-rules.js'
import {
  FAILURE_CLUE,
  type FailureClue,
  type FailureClueKind,
  type FailureEvidence,
  type FailureScene
} from './failure-clue-types.js'
import { pageMessageClues, valueClues } from './failure-clue-values.js'
import { snapshotPageUrl } from './failure-locators.js'
import {
  driverMessage,
  failureValues,
  isProblemText
} from './failure-values.js'
import { networkRequestWindow } from './network-window.js'
import { stepsIn } from './trace-outcome.js'
import type { TraceActionChild, TraceActionGroupNode } from './trace-player.js'
import type { CommandLog, NetworkRequest } from './types.js'

const MAX_CLUES = 4
/** Weaker evidence than this is noise beside a failure. */
const MIN_WEIGHT = 35

/** Evidence this strong names a cause; below it, it only shows what differed. */
const NAMES_A_CAUSE = 70

export function namesACause(clue: FailureClue): boolean {
  return clue.weight >= NAMES_A_CAUSE
}

/** What to call a failure's strongest evidence, so that nothing recorded beside it reads as its cause. */
export function clueHeading(kind: FailureClueKind, likely: boolean): string {
  if (likely) {
    return 'Likely cause'
  }
  return kind === FAILURE_CLUE.VALUE_DIFFERS
    ? 'What differed'
    : 'Recorded nearby'
}

/** A trace's times are rounded to the millisecond. */
const CHAIN_GAP_MS = 1

/** The lookup of two failures of one test that follow each other, when the other acted on what it did not find, as in `findElement(x).click()`: both fail with one error. In either order, as a run that records its order starts the lookup later. They run together, and a trace, which names no test on its rows, writes them end to end: a later row failed on its own. */
function chainedLookup(
  first: CommandLog | undefined,
  second: CommandLog
): CommandLog | undefined {
  if (
    !first ||
    first.error?.message !== second.error?.message ||
    startOf(second) > first.timestamp + CHAIN_GAP_MS
  ) {
    return undefined
  }
  const lookups = [first, second].filter((row) => row.command === 'findElement')
  return lookups.length === 1 ? lookups[0] : undefined
}

/** Failed rows whose failure another row tells: a lookup inside a failed wait for the same element, and one another command was chained to. */
export function repeatedFailures(
  commands: readonly CommandLog[]
): Set<CommandLog> {
  const failed = commands
    .filter(({ error }) => error)
    .sort((a, b) => startOf(a) - startOf(b))
  // Parallel workers number their rows alike, and their tests' rows interleave.
  const key = ({ testUid }: CommandLog, id?: number) => `${id} ${testUid}`
  const targets = new Map(failed.map((row) => [key(row, row.id), row.selector]))
  const lastOf = new Map<string, CommandLog>()
  const repeated = new Set<CommandLog>()
  for (const row of failed) {
    if (
      row.parentId !== undefined &&
      row.selector !== undefined &&
      targets.get(key(row, row.parentId)) === row.selector
    ) {
      repeated.add(row)
    }
    const attempt = key(row, row.attempt)
    const lookup = chainedLookup(lastOf.get(attempt), row)
    if (lookup) {
      repeated.add(lookup)
      // Paired once: a later lookup that fails alike failed on its own.
      lastOf.delete(attempt)
    } else {
      lastOf.set(attempt, row)
    }
  }
  return repeated
}

/** The rows a test shows as failed: not the polls a passing wait retried past, nor the ones a failed wait holds, nor any whose failure another tells. */
export function failedCommands(commands: readonly CommandLog[]): CommandLog[] {
  const retried = retriedRows(commands)
  const repeated = repeatedFailures(commands)
  return commands
    .filter(
      (command) =>
        command.parentId === undefined &&
        !repeated.has(command) &&
        effectiveFailure(command, retried)
    )
    .sort((a, b) => startOf(a) - startOf(b))
}

// Capitals only: a test can be titled "when signed in".
const GHERKIN_STEP = /^(Given|When|Then|And|But|\*)(?!\w)/

/** Whether a row's title is one step of a Cucumber scenario, not a test. */
export const isGherkinStep = (title: string): boolean =>
  GHERKIN_STEP.test(title)

function groupsAbove(
  children: readonly TraceActionChild[],
  commandIndex: number
): TraceActionGroupNode[] | undefined {
  for (const child of children) {
    if ('commandIndex' in child && child.commandIndex === commandIndex) {
      return []
    }
    const group = 'group' in child ? child.group : undefined
    const inside = 'group' in child ? child.group.children : child.children
    const below = groupsAbove(inside ?? [], commandIndex)
    if (below) {
      return group ? [group, ...below] : below
    }
  }
  return undefined
}

/** A step and the ones around it, outermost first: where a failure that is no row of the tree belongs. */
function groupsDownTo(
  children: readonly TraceActionChild[],
  callId?: string
): TraceActionGroupNode[] | undefined {
  for (const step of stepsIn(children)) {
    if (step.callId === callId) {
      return [step]
    }
    const below = groupsDownTo(step.children, callId)
    if (below) {
      return [step, ...below]
    }
  }
  return undefined
}

/** When the failed row's test began, by the trace's action tree: its innermost group that is not one step of a scenario. */
function testStart(
  failed: CommandLog,
  { commands, groups }: FailureEvidence
): number | undefined {
  const above =
    groups &&
    (groupsAbove(groups, commands.indexOf(failed)) ??
      groupsDownTo(groups, failed.stepUid))
  return above?.reverse().find((group) => !isGherkinStep(group.title))
    ?.startTime
}

/** The first page loaded in the test, else in the run: a page embedded in another never loads before it. */
function firstPageUrl(
  requests: readonly NetworkRequest[],
  from: number
): string | undefined {
  const pages = requests
    .filter(({ type, url }) => type === 'document' && /^https?:/i.test(url))
    .sort(
      (a, b) => networkRequestWindow(a).start - networkRequestWindow(b).start
    )
  const inTest = pages.find(
    (request) => networkRequestWindow(request).start >= from
  )
  return (inTest ?? pages[0])?.url
}

const PAGE_LOAD = /^(url|navigateTo|get|goto)$/i

/** The page load the failed row's page came from, when the test asked for it. */
function lastPageLoad(before: readonly CommandLog[]): CommandLog | undefined {
  return [...before]
    .reverse()
    .find((command) => PAGE_LOAD.test(command.command) && !command.error)
}

/** When the page the failed row was on began to load, by the load recorded for it or the command that asked for it, whichever is later: a link leaves a page too. */
function shownSince(
  requests: readonly NetworkRequest[],
  load?: CommandLog,
  pageUrl?: string,
  siteUrl?: string
): number | undefined {
  const pages = requests.filter(
    (request) => isPageLoad(request) && isOwnSite(request.url, siteUrl)
  )
  // None matches when the app changed its address without a load, or the look at the page came late.
  const shown = pages.filter(
    ({ url }) => pageUrl && pathOf(url) === pathOf(pageUrl)
  )
  const starts = (shown.length ? shown : pages).map(
    (request) => networkRequestWindow(request).start
  )
  const times = load ? [...starts, startOf(load)] : starts
  return times.length ? Math.max(...times) : undefined
}

/** What a page the test has since left asked for. What it changed on the server can still matter, and so can what made the page go. */
function isPastPage(
  request: NetworkRequest,
  before: readonly CommandLog[],
  pageSince = 0
): boolean {
  const { start, end } = networkRequestWindow(request)
  if (
    !/^(GET|HEAD)$/i.test(request.method ?? 'GET') ||
    start >= pageSince ||
    end >= pageSince
  ) {
    return false
  }
  const leftByTest = before.some(
    (command) => isPageChange(command) && startOf(command) >= start
  )
  return (
    leftByTest ||
    request.type === 'document' ||
    pageSince - start >= REDIRECT_WITHIN_MS
  )
}

/** The failed row's test up to it: the rows before it, and from when its evidence counts. */
function testBefore(failed: CommandLog, evidence: FailureEvidence) {
  const since = testStart(failed, evidence)
  const own = evidence.commands.filter(
    (command) =>
      command.testUid === failed.testUid &&
      command.attempt === failed.attempt &&
      startOf(command) >= (since ?? 0)
  )
  const first = Math.min(...own.map(startOf), startOf(failed))
  // A page can start loading just before its command's row does, so the run's first test also takes what came before its rows.
  const isFirstTest = evidence.commands.every(
    (command) => startOf(command) >= first
  )
  return {
    from: isFirstTest ? 0 : (since ?? first),
    before: own
      .filter((command) => startOf(command) < startOf(failed))
      .sort((a, b) => startOf(a) - startOf(b))
  }
}

function sceneOf(failed: CommandLog, evidence: FailureEvidence): FailureScene {
  const { from, before } = testBefore(failed, evidence)
  const failedAt = failed.timestamp
  const inTest = (at: number) => at >= from && at <= failedAt
  const pageUrl = snapshotPageUrl(failed.snapshotText)
  const load = lastPageLoad(before)
  const siteUrl = pageUrl ?? firstPageUrl(evidence.networkRequests, from)
  const pageSince = shownSince(
    evidence.networkRequests.filter((request) =>
      inTest(networkRequestWindow(request).start)
    ),
    load,
    pageUrl,
    siteUrl
  )
  return {
    failed,
    message: driverMessage(failed),
    failedAt,
    before,
    loadedAt: load?.timestamp,
    pageSince,
    requests: evidence.networkRequests.filter(
      (request) =>
        inTest(networkRequestWindow(request).start) &&
        !isPastPage(request, before, pageSince)
    ),
    pageErrors: evidence.consoleLogs.filter(
      (log) =>
        log.type === 'error' &&
        (log.source === undefined || log.source === LOG_SOURCES.BROWSER) &&
        inTest(log.timestamp) &&
        log.timestamp >= (pageSince ?? 0)
    ),
    expectsProblem: isProblemText(String(failureValues(failed).expected ?? '')),
    pageUrl,
    siteUrl
  }
}

/** The browser logs each failed request as a console error too, which would list one cause twice. */
function isRequestEcho(clue: FailureClue): boolean {
  return /Failed to load resource/i.test(clue.headline)
}

function strongestOfEach(clues: readonly FailureClue[]): FailureClue[] {
  const seen = new Set<string>()
  return clues.filter((clue) => {
    const known = seen.has(clue.headline)
    seen.add(clue.headline)
    return !known
  })
}

/** Why a command most likely failed, strongest evidence first: what the trace recorded around it, never a guess at the app's code. Empty when nothing around it explains it. */
export function failureClues(
  failed: CommandLog,
  evidence: FailureEvidence
): FailureClue[] {
  const scene = sceneOf(failed, evidence)
  const clues = [
    ...messageClues(scene),
    ...failedRequestClues(scene),
    ...pendingRequestClues(scene),
    ...pageErrorClues(scene),
    ...pageMessageClues(scene),
    ...valueClues(scene)
  ]
  const saysLoading = clues.some(
    ({ kind }) =>
      kind === FAILURE_CLUE.READ_TOO_EARLY ||
      kind === FAILURE_CLUE.MISSING_ELEMENT
  )
  const ranked = [...clues, ...(saysLoading ? [] : loadingClues(scene))]
    .filter((clue) => clue.weight >= MIN_WEIGHT && !isRequestEcho(clue))
    .sort((a, b) => b.weight - a.weight)
  return strongestOfEach(ranked).slice(0, MAX_CLUES)
}
