// Times a live-mode devtools run as the dashboard sees it, and prints the
// timings when the run ends (close the dashboard window, or press Ctrl+C).
//
//   pnpm measure:reset
//   pnpm measure:live <label> examples/wdio mocha/wdio.conf.ts
//
// It starts `wdio run` itself, finds the dashboard's port on that process,
// and listens on the dashboard's own WebSocket (/client), the stream the UI
// renders from. A rerun is detected from the clear the backend broadcasts
// when the dashboard asks for one, so each click on Rerun becomes a row.
// A label starting with `before` or `after` is compared with the figures
// recorded in webdriverio/devtools#670 and #673. Results are appended to
// results/live.txt beside this file. Needs `lsof` and `pgrep` (macOS, Linux).
import { execFile, execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const [label, dir, ...wdioArgs] = process.argv.slice(2)
if (!label || !dir || wdioArgs.length === 0) {
  console.error(
    'Usage: pnpm measure:live <label> <examples/wdio dir> <wdio run args...>'
  )
  process.exit(2)
}
const cwd = path.resolve(dir)
const wdioBin = path.join(cwd, 'node_modules/@wdio/cli/bin/wdio.js')
const resultsFile = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'results',
  'live.txt'
)

const t0 = Date.now()
// Browsers or drivers an earlier run left open compete with this one for the machine.
try {
  const leftovers = execFileSync('pgrep', ['-f', '--', '--allow-pre-commit-input'], { encoding: 'utf8' }).trim()
  if (leftovers) {
    console.warn(`Warning: ${leftovers.split('\n').length} automation browser process(es) from an earlier run are still open. Run pnpm measure:reset first for a clean measurement.`)
  }
} catch {
  // pgrep exits 1 when it finds nothing.
}

const child = spawn(process.execPath, [wdioBin, 'run', ...wdioArgs], {
  cwd,
  stdio: 'inherit'
})
process.on('SIGINT', () => child.kill('SIGINT'))

const runs = []
let current = newRun('Launch', t0)
let connectedAt
let firstMessageAt
// The launcher starts the dashboard server in its prepare hook, then starts the tests' worker: the gap is the hook's wait before tests run.
let listeningAt
let workerAt
// Whether a rerun replays: its test has a preserved baseline, and the latest rerun against it was launched as a replay.
const preserved = new Set()
let replayed = false
const kindNow = (run) => (run.testUid && preserved.has(run.testUid) && replayed ? 'replay' : 'live')

function newRun(name, start) {
  const run = {
    name,
    start,
    firstRow: undefined,
    firstFinishedRow: undefined,
    firstCommandStart: undefined,
    // By the command's start: a finished row can arrive twice (sent, then re-sent with its screenshot).
    pageLoads: new Map(),
    kind: undefined,
    testUid: undefined,
    firstResult: undefined,
    lastResult: undefined,
    results: new Map()
  }
  runs.push(run)
  return run
}

const toMs = (value) =>
  typeof value === 'number'
    ? value
    : typeof value === 'string'
      ? Date.parse(value)
      : NaN

function* testsOf(suites) {
  for (const chunk of [].concat(suites ?? [])) {
    for (const suite of Object.values(chunk ?? {})) {
      yield* walk(suite)
    }
  }
}

function* walk(suite) {
  for (const test of suite?.tests ?? []) {
    yield test
  }
  for (const child of suite?.suites ?? []) {
    yield* walk(child)
  }
}

function onMessage(raw) {
  const now = Date.now()
  firstMessageAt ??= now
  let message
  try {
    message = JSON.parse(String(raw))
  } catch {
    return
  }
  const { scope, data } = message
  if (scope === 'clearExecutionData' && data?.runStart) {
    current = newRun(`Rerun ${runs.length}`, now)
    current.testUid = data.uid
    return
  }
  if (scope === 'baseline:saved' && data?.testUid) {
    preserved.add(data.testUid)
    replayed = data.attempt?.networkReplayed === true
    return
  }
  if (scope === 'baseline:cleared' && data?.testUid) {
    preserved.delete(data.testUid)
    return
  }
  if (scope === 'commands' || scope === 'replaceCommand') {
    const rows = scope === 'commands' ? [].concat(data ?? []) : [data?.command]
    for (const row of rows.filter(Boolean)) {
      current.firstRow ??= now
      // A row's startTime is when its command started (epoch ms); a run's own commands start after its click.
      const started = typeof row.startTime === 'number' && row.startTime > 1e12 ? row.startTime : undefined
      if (started !== undefined && started >= current.start) {
        current.firstCommandStart = Math.min(current.firstCommandStart ?? started, started)
      }
      if (row.running !== true) {
        current.firstFinishedRow ??= now
        // A finished row's timestamp is when its command ended, so a url row's span is its page load.
        if (row.command === 'url' && started !== undefined && row.timestamp >= started) {
          current.pageLoads.set(started, row.timestamp - started)
        }
      }
    }
    return
  }
  if (scope === 'suites') {
    for (const test of testsOf(data)) {
      const ended = toMs(test.end)
      const finished = test.state === 'passed' || test.state === 'failed'
      if (!finished || !(ended >= current.start - 1000)) {
        continue
      }
      if (!current.results.has(test.uid)) {
        current.kind ??= kindNow(current)
        current.firstResult ??= now
        current.lastResult = now
      }
      current.results.set(test.uid, test.state)
    }
  }
}

async function listeningPorts(pid) {
  const out = await run('lsof', ['-nP', '-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN', '-Fn'])
  return [...out.matchAll(/^n.*:(\d+)$/gm)].map((match) => match[1])
}

function connect(port) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://localhost:${port}/client`)
    ws.onopen = () => resolve(ws)
    ws.onerror = () => resolve(undefined)
  })
}

// Polled without blocking, and gently: a busy poll would slow the very run it times.
const run = (cmd, args) =>
  new Promise((resolve) =>
    execFile(cmd, args, { encoding: 'utf8' }, (error, stdout) =>
      resolve(error ? '' : stdout)
    )
  )

/** When the launcher forks the first test worker (`@wdio/local-runner/build/run.js`, a child of the launcher). */
async function watchWorker() {
  while (child.exitCode === null && workerAt === undefined) {
    const found = await run('pgrep', ['-P', String(child.pid), '-f', 'local-runner/build/run.js'])
    if (found.trim()) {
      workerAt = Date.now()
    } else {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
}

async function attach() {
  while (child.exitCode === null) {
    const ports = await listeningPorts(child.pid)
    if (ports.length) {
      listeningAt ??= Date.now()
    }
    for (const port of ports) {
      const ws = await connect(port)
      if (ws) {
        connectedAt = Date.now()
        ws.onmessage = (event) => onMessage(event.data)
        return
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

const fmt = (ms) => (ms === undefined ? '-' : `${(ms / 1000).toFixed(2)}s`)
const mean = (values) =>
  values.length ? values.reduce((a, b) => a + b, 0) / values.length : undefined

/** The live-dashboard figures recorded in #670 and #673 (7 December 2026), to set this run's beside. */
const RECORDED = {
  before: { firstRow: 12600, rerunStart: 4000, rerunResult: 16550, pageLoad: '6.3 to 16.5 s', launcherWait: '0.95 s warm, 2.55 s cold' },
  after: { firstRow: 3800, rerunStart: 1480, rerunResult: 2710, pageLoad: '0.28 to 0.32 s', launcherWait: 'not measured' }
}

/** Mean click-to-first-command, mean click-to-result and the page-load range of a set of reruns. */
function summarize(reruns) {
  const starts = reruns
    .map((run) => run.firstCommandStart && run.firstCommandStart - run.start)
    .filter((ms) => ms !== undefined)
  const results = reruns
    .map((run) => run.lastResult && run.lastResult - run.start)
    .filter((ms) => ms !== undefined)
  const loads = reruns.flatMap((run) => [...run.pageLoads.values()])
  return {
    count: reruns.length,
    start: mean(starts),
    result: mean(results),
    loads: loads.length ? `${fmt(Math.min(...loads))} to ${fmt(Math.max(...loads))}` : '-'
  }
}

function crossCheck() {
  const kind = label.startsWith('before') ? 'before' : label.startsWith('after') ? 'after' : undefined
  const recorded = kind && RECORDED[kind]
  if (!recorded) {
    return [`(No recorded figures for label "${label}": start it with before or after to compare.)`]
  }
  const launch = runs[0]
  const reruns = runs.slice(1)
  const kindOf = (run) => run.kind ?? kindNow(run)
  // The recorded warm figures are a spec's later reruns, which attach to the kept browser; the first rerun starts one.
  const warm = kind === 'after' ? reruns.slice(1) : reruns
  const live = summarize(warm.filter((run) => kindOf(run) === 'live'))
  const replay = summarize(warm.filter((run) => kindOf(run) === 'replay'))
  const which = kind === 'after' ? 'live reruns after the first' : 'live reruns'
  const lines = [
    `Against the recorded figures (${kind}), live reruns only:`,
    `  First command shown, from launch     this run ${fmt(launch.firstRow && launch.firstRow - launch.start)}   recorded ${fmt(recorded.firstRow)}`,
    `  Launcher hook to worker start        this run ${secs(listeningAt, workerAt)}   recorded ${recorded.launcherWait}`,
    `  Rerun, click to first command start  this run ${fmt(live.start)} mean of ${live.count} (${which})   recorded ${fmt(recorded.rerunStart)}`,
    `  Rerun, click to result               this run ${fmt(live.result)} mean of ${live.count} (${which})   recorded ${fmt(recorded.rerunResult)}`,
    `  Page load inside a rerun (url)       this run ${live.loads} (${which})   recorded ${recorded.pageLoad}`
  ]
  if (replay.count) {
    lines.push(
      `Replay reruns (no recorded figure yet), mean of ${replay.count}:`,
      `  Click to first command start ${fmt(replay.start)}, click to result ${fmt(replay.result)}, page load ${replay.loads}`
    )
  }
  return lines
}

const secs = (from, to) =>
  from === undefined || to === undefined
    ? '-'
    : `${((to - from) / 1000).toFixed(2)}s`

function report(exitCode) {
  const header = [
    'Run',
    'Kind',
    'Started at',
    'First row',
    'First finished row',
    'First command start',
    'Page load',
    'First result',
    'All results',
    'Tests'
  ]
  const lines = runs.map((run) => {
    const states = [...run.results.values()]
    const failed = states.filter((state) => state === 'failed').length
    return [
      run.name,
      run === runs[0] ? '-' : (run.kind ?? kindNow(run)),
      secs(t0, run.start),
      secs(run.start, run.firstRow),
      secs(run.start, run.firstFinishedRow),
      secs(run.start, run.firstCommandStart),
      run.pageLoads.size ? [...run.pageLoads.values()].map(fmt).join(' ') : '-',
      secs(run.start, run.firstResult),
      secs(run.start, run.lastResult),
      `${states.length}${failed ? ` (${failed} failed)` : ''}`
    ]
  })
  const widths = header.map((_, i) =>
    Math.max(header[i].length, ...lines.map((line) => line[i].length))
  )
  const format = (cells) =>
    cells.map((cell, i) => cell.padEnd(widths[i])).join('  ')
  const notes = []
  if (connectedAt === undefined) {
    notes.push('Never reached the dashboard: no timings were taken.')
  } else if (
    runs[0].firstRow !== undefined &&
    runs[0].firstRow - connectedAt < 50 &&
    firstMessageAt === runs[0].firstRow
  ) {
    notes.push(
      'The first row came in the backlog sent on connecting, so the Launch first row is late by up to the connect time.'
    )
  }
  const text = [
    '',
    `== ${label}  ${new Date(t0).toISOString()}  ${cwd}  wdio run ${wdioArgs.join(' ')}  (exit ${exitCode})`,
    `Dashboard stream attached ${secs(t0, connectedAt)} after launch. Dashboard server listening ${secs(t0, listeningAt)}, first test worker started ${secs(t0, workerAt)} after launch. Each run's times count from its start: the launch, or the Rerun click.`,
    format(header),
    ...lines.map(format),
    ...notes,
    '',
    ...crossCheck(),
    ''
  ].join('\n')
  console.log(text)
  fs.mkdirSync(path.dirname(resultsFile), { recursive: true })
  fs.appendFileSync(resultsFile, text)
  console.log(`Saved to ${resultsFile}`)
}

attach()
watchWorker()
child.on('exit', (code) => {
  report(code)
  process.exit(code ?? 0)
})
