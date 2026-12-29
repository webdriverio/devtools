// Every result every query returns for a trace, and which secrets those results still hold.

import { traceActionDetail } from '../src/action-detail.js'
import { actionTree, traceActions } from '../src/action-list.js'
import { orderedActions } from '../src/actions.js'
import { traceBlankScreens } from '../src/blank-screens.js'
import { traceCompare } from '../src/compare.js'
import { traceConsole } from '../src/console.js'
import { traceErrors } from '../src/errors.js'
import { traceActionWithCauses } from '../src/failure-causes.js'
import { traceNetwork } from '../src/network.js'
import { traceNetworkRequest } from '../src/network-request.js'
import { traceStateOf } from '../src/open-trace.js'
import { traceTestSelector } from '../src/selector-test.js'
import { traceSummary } from '../src/summary.js'
import { traceScreenshot } from '../src/trace-screenshot.js'
import { traceSnapshot } from '../src/trace-snapshot.js'
import { traceSource } from '../src/trace-source.js'
import { traceTimeline } from '../src/timeline.js'
import { traceTranscript } from '../src/transcript.js'
import type { TraceComparison, TraceHandle } from '../src/types.js'
import { allPages, type openWritten } from './traces.js'

const ROOMY = { maxChars: 50_000 }

type Commands = Parameters<typeof openWritten>[0]['commands']

/** Opens a trace written from these commands, read as the trace under test is. */
export type OpenCopy = (commands: Commands) => Promise<TraceHandle>

/** The trace compared with copies of its rows that end before each top-level action, so the two part at that action wherever the rewritten rows still line up. */
export async function partedAtEachAction(
  handle: TraceHandle,
  openCopy: OpenCopy
): Promise<TraceComparison[]> {
  const { data } = traceStateOf(handle)
  const { commands } = data.trace
  const tops = actionTree(data).map((node) =>
    commands.indexOf(node.action.command)
  )
  return Promise.all(
    tops.map(async (at) =>
      traceCompare(handle, await openCopy(commands.slice(0, at)), ROOMY)
    )
  )
}

/** Each page of each listing, each action's detail and capture, and each request with its body; `decoderEcho` is what a failing image decoder's error repeats, and `openCopy` adds a comparison with a copy parted at each action. */
export async function everyResult(
  handle: TraceHandle,
  decoderEcho: string,
  openCopy?: OpenCopy
): Promise<unknown[]> {
  const { data } = traceStateOf(handle)
  const callIds = orderedActions(data).map((action) => action.callId)
  const network = allPages((cursor) =>
    traceNetwork(handle, { ...ROOMY, cursor })
  )
  const requestIds = network.flatMap((page) => page.items.map((row) => row.id))
  return [
    traceSummary(handle, ROOMY),
    ...(openCopy ? await partedAtEachAction(handle, openCopy) : []),
    ...allPages((cursor) => traceErrors(handle, { ...ROOMY, cursor })),
    ...allPages((cursor) => traceActions(handle, { ...ROOMY, cursor })),
    ...callIds.map((callId) => traceActionDetail(handle, callId, ROOMY)),
    ...(await Promise.all(
      callIds.map((callId) => traceActionWithCauses(handle, callId, ROOMY))
    )),
    ...callIds.map((callId) => traceSnapshot(handle, callId, ROOMY)),
    ...callIds.map((callId) => traceTestSelector(handle, callId, '*', ROOMY)),
    ...(await Promise.all(
      callIds.map((callId) => traceScreenshot(handle, callId))
    )),
    ...(traceTranscript(handle, ROOMY)
      ? allPages((cursor) => traceTranscript(handle, { ...ROOMY, cursor })!)
      : []),
    ...allPages((cursor) =>
      traceConsole(handle, { ...ROOMY, levels: [], cursor })
    ),
    ...network,
    ...allPages((cursor) => traceTimeline(handle, { ...ROOMY, cursor })),
    ...Object.keys(data.trace.sources).map((file) =>
      traceSource(handle, { file, line: 1, contextLines: 50, ...ROOMY })
    ),
    ...(await Promise.all(
      requestIds.map((id) =>
        traceNetworkRequest(handle, id, { ...ROOMY, body: true })
      )
    )),
    // A decoder's error can echo what it read, such as an entry name holding a recorded value.
    await traceBlankScreens(handle, async () => {
      throw new Error(`cannot decode resources/${decoderEcho}.png`)
    })
  ]
}

/** A password as Python records it, one character per element. */
function characterList(password: string): string {
  return JSON.stringify([...password]).slice(1, -1)
}

/** Each secret the results hold, in the forms a result can carry it: as typed, JSON-escaped, and one character per element. */
export function leaked(
  results: unknown[],
  secrets: readonly string[]
): string[] {
  const text = JSON.stringify(results)
  return secrets.filter((secret) =>
    [
      secret,
      JSON.stringify(secret).slice(1, -1),
      characterList(secret),
      JSON.stringify(characterList(secret)).slice(1, -1)
    ].some((form) => text.includes(form))
  )
}
