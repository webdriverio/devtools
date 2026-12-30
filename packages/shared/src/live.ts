import type { TestStatus } from './types.js'

/**
 * What an AI reaches of a live run started with `mcp: true`. Plain HTTP: none
 * of these connects at `WS_PATHS.client`, so an AI never wakes an adapter's
 * "UI ready" wait or ends a run by going away, and nothing is captured beyond
 * what the dashboard already receives.
 */
export const LIVE_API = {
  /** Each test the run reported so far, with its state (`LiveRunStatus`), which `devtools-mcp` shows when the user picks between dashboards. */
  status: '/api/live/status',
  /** The dashboard's tools over MCP (streamable HTTP), when the run was started with `mcp: true`. */
  mcp: '/mcp'
} as const

/** Folder under the user's home directory where each running dashboard with `mcp: true` leaves a `<port>.json` (`LiveDashboardRecord`), so `devtools-mcp` finds it on whatever port it took. */
export const LIVE_DASHBOARD_DIR = ['.wdio-devtools', 'live'] as const

/** What a running dashboard records about itself for `devtools-mcp`. */
export interface LiveDashboardRecord {
  /** The dashboard's address, e.g. `http://localhost:3002`. */
  url: string
  /** The backend's process, so a record left by one that died can be told apart. */
  pid: number
  startedAt: number
  /** The folder the run started in. */
  cwd: string
}

/** The hosts, as a URL names them, that reach a dashboard on this machine: the only ones its MCP tools answer and `devtools-mcp` forwards to. */
export const LIVE_LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'] as const

/** The host an AI reaches a dashboard bound to `hostname` at: `localhost` for an all-interfaces bind, undefined for a bind off loopback, where its MCP tools are off. */
export function liveMcpHost(hostname?: string): string | undefined {
  if (!hostname || hostname === '0.0.0.0' || hostname === '::') {
    return 'localhost'
  }
  const host = hostname === '::1' ? '[::1]' : hostname
  return (LIVE_LOOPBACK_HOSTS as readonly string[]).includes(host)
    ? host
    : undefined
}

/** The lines a run prints so the user can connect an AI to its dashboard. */
export function liveMcpHint(dashboardUrl: string): string[] {
  return [
    'Ask an AI about this run: add the DevTools MCP server to your AI client once, it finds the running dashboard on any port.',
    '  Claude Code: claude mcp add wdio-devtools -- npx -y -p @wdio/devtools-backend devtools-mcp',
    '  Any other client: command `npx -y -p @wdio/devtools-backend devtools-mcp`, or the HTTP URL ' +
      `${dashboardUrl}${LIVE_API.mcp}`
  ]
}

/** What a run with `mcp` on prints for a dashboard bound to `hostname`: how to connect an AI, or why its tools are off. */
export function liveMcpLines(
  hostname: string | undefined,
  port: number
): string[] {
  const host = liveMcpHost(hostname)
  return host
    ? liveMcpHint(`http://${host}:${port}`)
    : [
        `mcp needs a loopback bind (localhost, 127.0.0.1, ::1, 0.0.0.0 or ::), so the dashboard's MCP tools are off for hostname ${hostname}.`
      ]
}

export interface LiveTestStatus {
  uid: string
  title: string
  file?: string
  /** `pending` until the test reports a state, and again from a rerun's launch until its new attempt does. */
  state: TestStatus
  /** The failed test's error message. */
  error?: string
  start?: number
  end?: number
  /** Whether a preserved run of this test exists to compare a rerun against. */
  preserved: boolean
  /** The suite holding it: for a Cucumber step, its scenario, which is what a Cucumber rerun takes. */
  parent?: string
}

/** 200 response of `LIVE_API.status`. */
export interface LiveRunStatus {
  /** When the run's state began accumulating (epoch ms). */
  startedAt: number
  /** Whether a test process is connected now, the run's own or a rerun's. */
  workerConnected: boolean
  /** The run's test framework, as its metadata names it. */
  framework?: string
  counts: Record<TestStatus, number>
  /** Failed first, then running, then the rest in start order. */
  tests: LiveTestStatus[]
}

/** What `live_rerun` asks. The backend builds the run request from the test or suite it holds, as the dashboard's Rerun does, and refuses what the run's framework cannot rerun on its own. */
export interface LiveRerunRequest {
  /** A test's uid, or a suite's (a Cucumber scenario or feature), or `RUN_ALL_UID` (`*`) to run every test as the dashboard's Run All does. */
  testUid: string
  /** Preserve the test's current run first and compare the rerun with it (Preserve & Rerun). */
  preserve?: boolean
  /** With `preserve`: the rerun is served the preserved run's recorded responses instead of reaching the server. */
  replayNetwork?: boolean
}
