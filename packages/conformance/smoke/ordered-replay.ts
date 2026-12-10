// Usage: tsx ordered-replay.ts --adapter selenium|nightwatch [--replays N] [--port N] [--race-port N]
//
// Replays the race example's failure in its recorded order through the dashboard's own HTTP path, in a real browser:
// a standalone backend, the example's first run attached to it, live reruns until one fails, Preserve, then N replayed
// reruns. Exits non-zero unless every replay fails as the preserved run did. Run after `pnpm build`.

import { spawn, type ChildProcess } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import {
  BASELINE_API,
  REUSE_ENV,
  RUNNER_ENV,
  TESTS_API,
  runnerOf,
  type Metadata,
  type RunnerRequestBody
} from '@wdio/devtools-shared'

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..'
)
const ADAPTERS = {
  selenium: {
    cwd: 'packages/selenium-devtools',
    command: ['pnpm', 'example:race']
  },
  nightwatch: {
    cwd: 'packages/nightwatch-devtools',
    command: ['pnpm', 'example:race'],
    // An attached run does not hand the backend its config, so a rerun is told where it is.
    env: {
      [RUNNER_ENV.NIGHTWATCH_CONFIG]: path.join(
        ROOT,
        'examples/nightwatch/nightwatch.race.conf.cjs'
      )
    }
  }
} as const satisfies Record<
  string,
  { cwd: string; command: readonly string[]; env?: Record<string, string> }
>
/** Live reruns tried for a failing recording; the race fails about one run in two. */
const RECORDING_TRIES = 20
const RUN_WITHIN_MS = 120_000

const { values } = parseArgs({
  options: {
    adapter: { type: 'string' },
    replays: { type: 'string', default: '5' },
    port: { type: 'string', default: '3199' },
    'race-port': { type: 'string', default: '4599' }
  }
})
const adapter = ADAPTERS[values.adapter as keyof typeof ADAPTERS]
if (!adapter) {
  throw new Error(
    `--adapter must be one of: ${Object.keys(ADAPTERS).join(', ')}`
  )
}
const PORT = Number(values.port)
const BASE = `http://localhost:${PORT}`
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

interface TestEntry {
  uid: string
  title: string
  fullTitle?: string
  file?: string
  callSource?: string
  state?: string
  end?: string
  error?: { message?: string }
}

/** What the dashboard's client socket has seen of the run under test. */
class Dashboard {
  metadata: Metadata | undefined
  test: TestEntry | undefined
  #finishedAt = 0
  #clearedAt = 0
  #rows = ''

  listen(socket: WebSocket): void {
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data)) as {
        scope?: string
        data?: unknown
      }
      if (message.scope === 'metadata') {
        this.metadata = { ...this.metadata, ...(message.data as Metadata) }
      } else if (message.scope === 'clearExecutionData') {
        this.#clearedAt = Date.now()
        this.#rows = ''
      } else if (message.scope === 'commands') {
        this.#rows += JSON.stringify(message.data)
      } else if (message.scope === 'suites') {
        for (const chunk of [message.data].flat()) {
          Object.values(chunk ?? {}).forEach((suite) => this.#walk(suite))
        }
      }
    })
  }

  #walk(suite: { file?: string; tests?: unknown[]; suites?: unknown[] }): void {
    for (const test of suite.tests ?? []) {
      if (typeof test === 'object' && test && 'title' in test) {
        const entry = test as TestEntry
        this.test = { ...entry, file: entry.file ?? suite.file }
        if (
          (entry.state === 'passed' || entry.state === 'failed') &&
          entry.end
        ) {
          this.#finishedAt = Date.now()
        }
      }
    }
    for (const child of suite.suites ?? []) {
      this.#walk(child as typeof suite)
    }
  }

  /** The test's outcome once a run started after `since` has finished: pass, or which of the race's two bugs failed it. */
  async outcome(since: number): Promise<string> {
    const deadline = Date.now() + RUN_WITHIN_MS
    while (!(this.#finishedAt > since && this.#clearedAt <= this.#finishedAt)) {
      if (Date.now() > deadline) {
        throw new Error('timed out waiting for the run to finish')
      }
      await sleep(100)
    }
    await sleep(500)
    if (this.test?.state === 'passed') {
      return 'pass'
    }
    // Nightwatch's assert.equal fails the test without an error on it: its failing row says what differed.
    const failure = `${this.test?.error?.message ?? ''} ${this.#rows}`
    return /Welcome, undefined/.test(failure)
      ? 'welcome'
      : /Hello undefined/.test(failure)
        ? 'greeting'
        : `failed otherwise: ${this.test?.error?.message ?? 'no message'}`
  }
}

function start(
  command: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv
): ChildProcess {
  const child = spawn(command[0], command.slice(1), {
    cwd: path.join(ROOT, cwd),
    env: { ...process.env, ...env },
    stdio: ['ignore', 'inherit', 'inherit'],
    detached: true
  })
  return child
}

async function connect(): Promise<WebSocket> {
  for (let attempt = 0; ; attempt++) {
    try {
      const socket = new WebSocket(`ws://localhost:${PORT}/client`)
      await new Promise((resolve, reject) => {
        socket.addEventListener('open', resolve, { once: true })
        socket.addEventListener('error', reject, { once: true })
      })
      return socket
    } catch (error) {
      if (attempt > 100) {
        throw error
      }
      await sleep(300)
    }
  }
}

async function post(route: string, body: unknown): Promise<void> {
  const res = await fetch(BASE + route, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  })
  if (!res.ok) {
    throw new Error(`${route} answered ${res.status}: ${await res.text()}`)
  }
}

/** The body the dashboard sends to rerun one test (`runPayload` in the app). */
function rerunBody(
  dashboard: Dashboard,
  replayFrom?: string
): RunnerRequestBody {
  const test = dashboard.test!
  const options = dashboard.metadata?.options as
    Record<string, string | undefined> | undefined
  return {
    uid: test.uid,
    entryType: 'test',
    specFile: test.file,
    fullTitle: test.fullTitle,
    label: test.title,
    callSource: test.callSource,
    runAll: false,
    framework: runnerOf(dashboard.metadata),
    configFile: options?.configFilePath || options?.configFile,
    rerunCommand: options?.rerunCommand,
    launchCommand: options?.launchCommand,
    preserveBaseline: true,
    ...(replayFrom ? { replayFrom } : {})
  }
}

async function rerun(dashboard: Dashboard, replay: boolean): Promise<string> {
  const since = Date.now()
  await post(
    TESTS_API.run,
    rerunBody(dashboard, replay ? dashboard.test!.uid : undefined)
  )
  return dashboard.outcome(since)
}

/** Live reruns until the race fails, then Preserve; resolves to how it failed. */
async function preserveAFailure(dashboard: Dashboard): Promise<string> {
  let recorded = await dashboard.outcome(0)
  for (let tries = 0; recorded === 'pass'; tries++) {
    if (tries >= RECORDING_TRIES) {
      throw new Error(`no failing run in ${RECORDING_TRIES} live reruns`)
    }
    recorded = await rerun(dashboard, false)
  }
  if (recorded.startsWith('failed otherwise')) {
    throw new Error(`the race example ${recorded}`)
  }
  await post(BASELINE_API.preserve, {
    testUid: dashboard.test!.uid,
    scope: 'test'
  })
  return recorded
}

function stopAll(children: ChildProcess[]): void {
  for (const child of children) {
    try {
      process.kill(-child.pid!, 'SIGTERM')
    } catch (error) {
      // A run that ended on its own took its process group with it.
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
        throw error
      }
    }
  }
}

async function main(): Promise<void> {
  const raceEnv = { RACE_PORT: values['race-port'] }
  const children: ChildProcess[] = [
    start(
      ['node', 'packages/backend/dist/server.js', '--port', String(PORT)],
      '.',
      {
        ...raceEnv,
        ...('env' in adapter ? adapter.env : {}),
        [RUNNER_ENV.RUNNER_CWD]: path.join(ROOT, adapter.cwd)
      }
    )
  ]
  try {
    const dashboard = new Dashboard()
    dashboard.listen(await connect())
    children.push(
      start(adapter.command, adapter.cwd, {
        ...raceEnv,
        [REUSE_ENV.REUSE]: '1',
        [REUSE_ENV.HOST]: 'localhost',
        [REUSE_ENV.PORT]: String(PORT)
      })
    )
    const recorded = await preserveAFailure(dashboard)
    const outcomes: string[] = []
    for (let i = 0; i < Number(values.replays); i++) {
      outcomes.push(await rerun(dashboard, true))
    }
    console.log(
      `ordered replay (${values.adapter}): recorded ${recorded}; replays ${outcomes.join(', ')}`
    )
    if (outcomes.some((outcome) => outcome !== recorded)) {
      throw new Error(
        `a replay did not fail as the preserved run did (${recorded})`
      )
    }
  } finally {
    stopAll(children)
  }
}

await main()
process.exit(0)
