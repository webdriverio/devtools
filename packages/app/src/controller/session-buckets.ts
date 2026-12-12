import type {
  CommandLog,
  ConsoleLog,
  NetworkRequest
} from '@wdio/devtools-shared'
import { mergeNetworkRequests, replaceCommand } from './contextUpdates.js'

/** Bucket for frames with no sessionId: older adapters and Python send one implicit session. */
export const DEFAULT_SESSION_KEY = ''

export interface SessionData {
  commands: CommandLog[]
  mutations: TraceMutation[]
  consoleLogs: ConsoleLog[]
  networkRequests: NetworkRequest[]
  sources: Record<string, string>
}

export type SessionDataKind = keyof SessionData

const emptySession = (): SessionData => ({
  commands: [],
  mutations: [],
  consoleLogs: [],
  networkRequests: [],
  sources: {}
})

const hasData = (data: SessionData) =>
  data.commands.length > 0 ||
  data.mutations.length > 0 ||
  data.consoleLogs.length > 0 ||
  data.networkRequests.length > 0 ||
  Object.keys(data.sources).length > 0

/** Live data per browser session, so a worker driving several sessions keeps each one's rows apart. */
export class SessionBuckets {
  readonly #buckets = new Map<string, SessionData>()

  #bucket(key: string): SessionData {
    let data = this.#buckets.get(key)
    if (!data) {
      data = emptySession()
      this.#buckets.set(key, data)
    }
    return data
  }

  has(key: string): boolean {
    return this.#buckets.has(key)
  }

  get(key: string): SessionData {
    return this.#buckets.get(key) ?? emptySession()
  }

  addCommands(key: string, rows: CommandLog[]) {
    const data = this.#bucket(key)
    data.commands = [...data.commands, ...rows]
  }

  replaceCommand(key: string, oldTimestamp: number, command: CommandLog) {
    const data = this.#bucket(key)
    data.commands = replaceCommand(data.commands, oldTimestamp, command)
  }

  addMutations(key: string, rows: TraceMutation[]) {
    const data = this.#bucket(key)
    data.mutations = [...data.mutations, ...rows]
  }

  addConsoleLogs(key: string, rows: ConsoleLog[]) {
    const data = this.#bucket(key)
    data.consoleLogs = [...data.consoleLogs, ...rows]
  }

  addNetworkRequests(key: string, rows: NetworkRequest[]) {
    const data = this.#bucket(key)
    data.networkRequests = mergeNetworkRequests(data.networkRequests, rows)
  }

  addSources(key: string, sources: Record<string, string>) {
    const data = this.#bucket(key)
    data.sources = { ...data.sources, ...sources }
  }

  /** Sources are environment-level and survive a run reset. */
  clearExecution() {
    for (const [key, data] of this.#buckets) {
      data.commands = []
      data.mutations = []
      data.consoleLogs = []
      data.networkRequests = []
      if (!hasData(data)) {
        this.#buckets.delete(key)
      }
    }
  }

  clear() {
    this.#buckets.clear()
  }

  hasData(): boolean {
    return [...this.#buckets.values()].some(hasData)
  }

  /** The bucket to show: the selected session, even if empty once tagged sessions exist, else the default bucket once it has data, else the session the metadata dropdown falls back to, else the latest created. */
  resolve(selected?: string, metadataKey?: string): string {
    const sessions = [...this.#buckets.keys()].filter(
      (key) => key !== DEFAULT_SESSION_KEY
    )
    if (
      selected !== undefined &&
      (this.#buckets.has(selected) || sessions.length > 0)
    ) {
      return selected
    }
    const fallback = this.#buckets.get(DEFAULT_SESSION_KEY)
    if (fallback && hasData(fallback)) {
      return DEFAULT_SESSION_KEY
    }
    if (metadataKey !== undefined && this.#buckets.has(metadataKey)) {
      return metadataKey
    }
    return sessions.length ? sessions[sessions.length - 1] : DEFAULT_SESSION_KEY
  }
}
