/**
 * Which running dashboard the live tools answer from. With one running it is
 * used; with several, no tool answers from any until the user picks one by its
 * port (`select`), and that one answers until the user switches.
 */

import {
  LIVE_API,
  LIVE_LOOPBACK_HOSTS,
  type LiveDashboardRecord,
  type LiveRunStatus,
  type TestStatus
} from '@wdio/devtools-shared'
import { truncateText } from '@wdio/devtools-trace-query'

import { liveDashboards } from './discovery.js'

/** Tests named per dashboard in the choices: enough for the user to recognise the run. */
const CHOICE_TESTS = 5
const CHOICE_TITLE_CHARS = 100
/** Longest a dashboard may take to list its run. */
const STATUS_TIMEOUT_MS = 60_000

export const NO_LIVE_DASHBOARD =
  'No WebdriverIO DevTools dashboard is running with its MCP tools on. Start the tests in live mode with `mcp: true` in the devtools options, then ask again.'

export const CHOOSE_LIVE_DASHBOARD =
  'Several DevTools dashboards are running, so none was asked. Show the user these choices (port, framework, project folder, start time, first tests), ask which one to use, then call live_select with its port. The user can switch to another the same way at any time.'

/** A running dashboard as the user picks it. */
export interface LiveDashboardChoice {
  port: number
  url: string
  /** The folder its run started in. */
  folder: string
  /** When it started, ISO 8601. */
  started: string
  framework?: string
  counts?: Record<TestStatus, number>
  /** Its first tests, failed first. */
  tests: string[]
  /** Whether the live tools answer from it now. */
  selected: boolean
}

/** Where a live call goes: a dashboard's address (with a note for the user when the one they used closed), or a reply instead of an answer. */
export type LiveDashboardTarget =
  | { url: string; note?: string }
  | { reply: string; choices?: LiveDashboardChoice[] }

/** A live backend's address: http(s) on this machine only, since a live run is the user's own. */
export function liveBackend(location: string): URL {
  const url = new URL(location)
  if (
    !/^https?:$/.test(url.protocol) ||
    !(LIVE_LOOPBACK_HOSTS as readonly string[]).includes(url.hostname)
  ) {
    throw new Error(
      `A live backend is reached on this machine only (localhost, 127.0.0.1 or [::1]), not ${url.origin}`
    )
  }
  return url
}

/** The live run as the backend holds it: every test so far, its counts and its framework. */
export async function liveRunState(backend: string): Promise<LiveRunStatus> {
  const url = new URL(LIVE_API.status, liveBackend(backend))
  let response: Response
  try {
    response = await fetch(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(STATUS_TIMEOUT_MS)
    })
  } catch (error) {
    throw new Error(
      `No devtools backend answered at ${url.origin}: start a run in live mode, or pass the address it printed (${(error as Error).message})`
    )
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as {
      error?: string
    }
    throw new Error(
      `The devtools backend refused ${LIVE_API.status}: ${body.error ?? `HTTP ${response.status}`}`
    )
  }
  return (await response.json()) as LiveRunStatus
}

function portOf(url: string): number {
  return Number(new URL(url).port)
}

export class LiveDashboardSelection {
  #selected: string | undefined
  readonly #dashboards: () => LiveDashboardRecord[]

  constructor(dashboards: () => LiveDashboardRecord[] = liveDashboards) {
    this.#dashboards = dashboards
  }

  /** The dashboard the next call goes to; with several running and none picked, the choices instead. */
  async target(): Promise<LiveDashboardTarget> {
    const running = this.#dashboards()
    const picked = this.#selected
    if (picked && running.some((d) => d.url === picked)) {
      return { url: picked }
    }
    this.#selected = undefined
    const closed = picked
      ? `The dashboard on port ${portOf(picked)} has closed. `
      : ''
    if (running.length === 1) {
      this.#selected = running[0]!.url
      return {
        url: this.#selected,
        ...(closed
          ? {
              note: `${closed}This answer is from the one running now, on port ${portOf(this.#selected)}.`
            }
          : {})
      }
    }
    if (!running.length) {
      return { reply: `${closed}${NO_LIVE_DASHBOARD}` }
    }
    return {
      reply: `${closed}${CHOOSE_LIVE_DASHBOARD}`,
      choices: await this.choices()
    }
  }

  /** Every running dashboard, latest first, as the user picks from them. */
  async choices(): Promise<LiveDashboardChoice[]> {
    return Promise.all(
      this.#dashboards().map(async (dashboard) => {
        const status = await liveRunState(dashboard.url).catch(() => undefined)
        return {
          port: portOf(dashboard.url),
          url: dashboard.url,
          folder: dashboard.cwd,
          started: new Date(dashboard.startedAt).toISOString(),
          ...(status?.framework ? { framework: status.framework } : {}),
          ...(status ? { counts: status.counts } : {}),
          tests: (status?.tests ?? [])
            .slice(0, CHOICE_TESTS)
            .map((test) => truncateText(test.title, CHOICE_TITLE_CHARS).text),
          selected: dashboard.url === this.#selected
        }
      })
    )
  }

  /** Answers every later call from the dashboard on this port, until called again. */
  select(port: number): LiveDashboardRecord {
    const running = this.#dashboards()
    const dashboard = running.find((d) => portOf(d.url) === port)
    if (!dashboard) {
      throw new Error(
        `No DevTools dashboard with MCP on is running on port ${port}. Running: ${running.map((d) => portOf(d.url)).join(', ') || 'none'}.`
      )
    }
    this.#selected = dashboard.url
    return dashboard
  }

  /** Forgets the pick when its dashboard stopped answering. */
  forget(url: string): void {
    if (this.#selected === url) {
      this.#selected = undefined
    }
  }
}
