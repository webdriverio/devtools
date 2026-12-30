// Wire format for the WebSocket bridge between backend (sender) and app
// (receiver). Single source of truth — see CLAUDE.md § Layering.
//
// Every payload the backend pushes via `sendUpstream` has a matching scope
// here, and the generic discriminated-union maps scope → payload shape so
// the receiving side gets exact typing per branch.

import type {
  BaselineClearedWsPayload,
  BaselineSavedWsPayload
} from './baseline.js'
import type { ReplayReport } from './replay-report.js'
import type { WS_SCOPE } from './routes.js'
import type { ReplaceCommandWsPayload, TraceLog } from './types.js'

/** Scopes that piggyback the standard {@link TraceLog} payload shape. */
export type TraceScope = keyof TraceLog

/** Scopes that carry their own dedicated payload (defined in shared too). */
export type ControlScope =
  | 'testStopped'
  | 'clearExecutionData'
  | 'replaceCommand'
  | 'baseline:saved'
  | 'baseline:cleared'
  | typeof WS_SCOPE.replayReport
  | typeof WS_SCOPE.fileSaved
  | typeof WS_SCOPE.runPlan

export type WsMessageScope = TraceScope | ControlScope

/**
 * Payload broadcast under the `clearExecutionData` scope.
 *
 * Two unrelated events arrive under this one scope, and only the sender can
 * tell them apart: a RUN STARTING because someone pressed Run/Rerun, and a
 * single entry resetting inside a run already in flight (Nightwatch re-emits a
 * cucumber scenario suite that way). `runStart` marks the first, so a receiver
 * never has to infer it from the uid — inferring it from the uid is what made
 * the second rerun of a session keep the first one's console and network rows.
 */
export interface ClearExecutionDataWsPayload {
  uid?: string
  entryType?: 'suite' | 'test'
  /** The tests and suites a run of several starts, instead of `uid`. */
  entries?: { uid: string; entryType: 'suite' | 'test' }[]
  clearSuiteTree?: boolean
  runStart?: boolean
}

/** `reason` is set when the run ended by itself with a test it never reported. */
export interface TestStoppedWsPayload {
  stopped: true
  timestamp: number
  reason?: string
  /** The entries whose rerun stopped; absent when every test did. */
  uids?: string[]
}

/** `file` is spelled as the run recorded it, or absolute for a file beside one it recorded. */
export interface FileSavedWsPayload {
  /** Numbers the save: every open dashboard is told of it, and the first to rerun for it is the one that does. */
  save: number
  file: string
  /** Whether the run recorded this file, rather than one beside it. */
  recorded: boolean
  /** The tests and suites whose name the save took out of the file, by uid: a filter for the old name would run nothing. */
  renamed?: string[]
}

/** What a run is about to do, known before its files report their tests. */
export interface RunPlanWsPayload {
  /** How many tests each spec file holds, by the path its suite reports; absent once the run is over. */
  files?: Record<string, number>
}

/** Discriminated-union envelope for every message that crosses the WS. */
export interface SocketMessage<T extends WsMessageScope = WsMessageScope> {
  scope: T
  /** The worker connection it arrived on, which the backend adds for the dashboard: parallel workers share one. */
  worker?: number
  data: T extends keyof TraceLog
    ? TraceLog[T]
    : T extends 'clearExecutionData'
      ? ClearExecutionDataWsPayload
      : T extends 'replaceCommand'
        ? ReplaceCommandWsPayload
        : T extends 'baseline:saved'
          ? BaselineSavedWsPayload
          : T extends 'baseline:cleared'
            ? BaselineClearedWsPayload
            : T extends 'testStopped'
              ? TestStoppedWsPayload
              : T extends typeof WS_SCOPE.replayReport
                ? ReplayReport
                : T extends typeof WS_SCOPE.fileSaved
                  ? FileSavedWsPayload
                  : T extends typeof WS_SCOPE.runPlan
                    ? RunPlanWsPayload
                    : unknown
}

/** Payload type for a given WS scope. Inverse of `SocketMessage<T>['data']` —
 *  useful at the SENDER boundary to constrain what callers may pass. */
export type WsPayloadFor<T extends WsMessageScope> = SocketMessage<T>['data']
