// Every result every query returns for a trace, and which secrets those results still hold.

import { traceActionDetail } from '../src/action-detail.js'
import { traceActions } from '../src/action-list.js'
import { orderedActions } from '../src/actions.js'
import { traceBlankScreens } from '../src/blank-screens.js'
import { traceConsole } from '../src/console.js'
import { traceErrors } from '../src/errors.js'
import { traceNetwork } from '../src/network.js'
import { traceNetworkRequest } from '../src/network-request.js'
import { traceStateOf } from '../src/open-trace.js'
import { traceSummary } from '../src/summary.js'
import { traceScreenshot } from '../src/trace-screenshot.js'
import { traceSnapshot } from '../src/trace-snapshot.js'
import { traceTranscript } from '../src/transcript.js'
import type { TraceHandle } from '../src/types.js'
import { allPages } from './traces.js'

const ROOMY = { maxChars: 50_000 }

/** Each page of each listing, each action's detail and capture, and each request with its body; `decoderEcho` is what a failing image decoder's error repeats. */
export async function everyResult(
  handle: TraceHandle,
  decoderEcho: string
): Promise<unknown[]> {
  const { data } = traceStateOf(handle)
  const callIds = orderedActions(data).map((action) => action.callId)
  const network = allPages((cursor) =>
    traceNetwork(handle, { ...ROOMY, cursor })
  )
  const requestIds = network.flatMap((page) => page.items.map((row) => row.id))
  return [
    traceSummary(handle, ROOMY),
    ...allPages((cursor) => traceErrors(handle, { ...ROOMY, cursor })),
    ...allPages((cursor) => traceActions(handle, { ...ROOMY, cursor })),
    ...callIds.map((callId) => traceActionDetail(handle, callId, ROOMY)),
    ...callIds.map((callId) => traceSnapshot(handle, callId, ROOMY)),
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
