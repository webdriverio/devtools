import {
  isPageResource,
  isResourceReRead,
  replaceCommandIndex,
  type ActionSnapshot,
  type Metadata
} from '@wdio/devtools-shared'

import type {
  CommandLogLike,
  NetworkRequestLike,
  SessionStreams
} from './types.js'
import { withValidNativeSource } from './utils.js'

/** Append a wire payload that should be a list. A scope arriving as anything
 *  else is a malformed frame, not a reason to throw inside the message loop. */
function appendArray<T>(target: T[], data: unknown): void {
  if (Array.isArray(data)) {
    target.push(...(data as T[]))
  }
}

/** Applies one stream frame to the session that sent it. */
export function recordStream(
  streams: SessionStreams,
  scope: string,
  data: unknown
): void {
  switch (scope) {
    case 'commands':
      appendArray(streams.commands, data)
      return
    case 'replaceCommand': {
      // A command is sent first, then re-sent with late-attached fields
      // (e.g. a per-command screenshot). Apply the replacement so preserved
      // baselines carry those fields instead of the initial bare command.
      const payload = data as {
        oldTimestamp?: number
        command?: CommandLogLike
      }
      if (payload?.command) {
        replaceCommand(streams, payload.oldTimestamp, payload.command)
      }
      return
    }
    case 'consoleLogs':
      appendArray(streams.consoleLogs, data)
      return
    case 'networkRequests':
      if (Array.isArray(data)) {
        mergeNetwork(streams, data as NetworkRequestLike[])
      }
      return
    case 'mutations':
      appendArray(streams.mutations, data)
      return
    case 'orderEvents':
      appendArray(streams.orderEvents, data)
      return
    case 'sources':
      Object.assign(streams.sources, data as Record<string, string>)
      return
    case 'metadata':
      // Last one wins, mirroring the exporter: a run that replaces its
      // session carries the latest session's identity.
      streams.metadata = data as Metadata
      return
    case 'logs':
      appendArray(streams.traceLogs, data)
      return
    case 'actionSnapshots':
    case 'screencastFrames':
    case 'pageResources':
    case 'resourceReReads':
      recordTraceStream(streams, scope, data)
      return
  }
}

function replaceCommand(
  streams: SessionStreams,
  oldTimestamp: number | undefined,
  command: CommandLogLike
) {
  const cmds = streams.commands
  const idx = replaceCommandIndex(cmds, oldTimestamp, command)
  if (idx === -1) {
    cmds.push(command)
  } else {
    cmds[idx] = command
  }
}

/** Streams only a trace archive reads: an adapter exporting through here sends what the JS adapters hand their exporter in-process. */
function recordTraceStream(
  streams: SessionStreams,
  scope:
    | 'actionSnapshots'
    | 'screencastFrames'
    | 'pageResources'
    | 'resourceReReads',
  data: unknown
) {
  if (scope === 'pageResources') {
    mergePageResources(streams, data)
    return
  }
  if (scope === 'resourceReReads') {
    // Untrusted wire data: a malformed read is dropped rather than reach the trace writer.
    appendArray(
      streams.resourceReReads,
      Array.isArray(data) ? data.filter(isResourceReRead) : undefined
    )
    return
  }
  if (scope === 'actionSnapshots') {
    appendArray(
      streams.actionSnapshots,
      Array.isArray(data)
        ? data
            .filter(
              (s): s is ActionSnapshot => typeof s === 'object' && s !== null
            )
            .map(withValidNativeSource)
        : undefined
    )
    return
  }
  // Frames arrive in batches: a run's buffer can reach the recorder's cap, and one message carrying all of it would sit near the socket's payload limit.
  appendArray<unknown>(streams[scope], data)
}

/** One per URL: every document re-reads what it used, and the bytes are the same. */
function mergePageResources(streams: SessionStreams, data: unknown) {
  if (!Array.isArray(data)) {
    return
  }
  const stored = streams.pageResources
  const urls = new Set(stored.map((r) => r.url))
  for (const resource of data.filter(isPageResource)) {
    if (!urls.has(resource.url)) {
      urls.add(resource.url)
      stored.push(resource)
    }
  }
}

function mergeNetwork(streams: SessionStreams, incoming: NetworkRequestLike[]) {
  const byId = new Map<string, number>()
  streams.networkRequests.forEach((r, i) => {
    if (r?.id) {
      byId.set(String(r.id), i)
    }
  })
  for (const req of incoming) {
    if (!req?.id) {
      streams.networkRequests.push(req)
      continue
    }
    const idx = byId.get(String(req.id))
    if (idx === undefined) {
      byId.set(String(req.id), streams.networkRequests.length)
      streams.networkRequests.push(req)
    } else {
      streams.networkRequests[idx] = req
    }
  }
}
