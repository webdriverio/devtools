import type {
  ActionSnapshot,
  CommandLog,
  ConsoleLog,
  Metadata,
  NetworkRequest,
  OrderEvent,
  PageResource,
  ResourceReRead,
  ScreencastFrame,
  TestError,
  TestStatus,
  TraceMutation
} from '@wdio/devtools-shared'

// Backend storage uses the canonical shared types. The `*Like` aliases below
// are kept so existing backend code that referenced them continues to compile;
// new code should use the shared types directly.
export type CommandLogLike = CommandLog
export type ConsoleLogLike = ConsoleLog
export type NetworkRequestLike = NetworkRequest

// `TraceMutation` in shared is deliberately the Node-safe version of the
// browser-side shape — string literals instead of DOM node types — so it flows
// here without dragging the DOM lib into shared's compilation.
export type MutationLike = TraceMutation

export type NodeState = TestStatus
export type NodeError = TestError

export interface TimeWindowNode {
  uid: string
  kind: 'suite' | 'test'
  title?: string
  fullTitle?: string
  file?: string
  callSource?: string
  start?: number
  end?: number
  state?: NodeState
  error?: NodeError
  /** The browser of the session that ran this node, kept once it ends. */
  browserName?: string
  childUids: string[]
}

export type { PreservedAttempt, PreservedStep } from '@wdio/devtools-shared'

/** What one browser session streamed. A run whose frames carry no session id has one. */
export interface SessionStreams {
  commands: CommandLog[]
  consoleLogs: ConsoleLog[]
  networkRequests: NetworkRequest[]
  mutations: MutationLike[]
  sources: Record<string, string>
  /** Last `metadata` frame the session sent. Preserve & Rerun never needed it;
   *  a trace artifact does — it carries the session identity and capabilities
   *  the viewer reads. */
  metadata?: Metadata
  /** Raw `logs` frames, the trace's transcript source. Only the JS adapters
   *  send these, so this is routinely empty. */
  traceLogs: string[]
  /** Per-action snapshots: the page's element tree beside each action, which
   *  is what the A11y tab reads. A defined TraceLog scope no adapter sent
   *  until now — the exporter synthesizes bare ones from command screenshots
   *  when it gets none, which carries a picture but no elements. */
  actionSnapshots: ActionSnapshot[]
  /** Dense screencast frames for the trace filmstrip. The JS adapters hand
   *  their recorder's buffer straight to the exporter in-process; an adapter
   *  that exports through here has to send them, so they accumulate like any
   *  other stream. Empty unless the adapter asked for a filmstrip. */
  screencastFrames: ScreencastFrame[]
  /** Stylesheets and fonts read back in trace mode, one per URL; the trace writer keeps what each archive uses. */
  pageResources: PageResource[]
  /** Those reads, whose network rows the trace writer drops. */
  resourceReReads: ResourceReRead[]
  /** With `recordOrder`: the events the run's pages saw, in order. */
  orderEvents: OrderEvent[]
}

/** One session's streams beside the test tree every session shares, which is what the trace exporter reads. */
export interface ActiveRun extends SessionStreams {
  nodes: Map<string, TimeWindowNode>
  startedAt: number
}
