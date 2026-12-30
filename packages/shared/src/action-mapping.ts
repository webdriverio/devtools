// Helpers over the trace action vocabulary, beside the ACTION_MAP they read —
// here rather than in `core` because both the capture side and the trace
// transforms need them, and the transforms must not depend on adapter logic. Ported from Vince Graics' PR #209 (`@wdio/tracing-service`); the
// existing devtools UI uses its own denylist (`INTERNAL_COMMANDS`) — this map
// is for the trace.zip exporter to filter + rename in one step.

import {
  ACTION_MAP,
  ASSERT_ACTION_CLASS,
  COMMAND_BY_ACTION,
  isWaitAction,
  mapAssertCommand,
  type TraceAction
} from './trace-actions.js'

export type { TraceAction }
export { ASSERT_ACTION_CLASS, mapAssertCommand }

// Excluded by design:
//   clearValue — WDIO fires it inside setValue (duplicate events). `addValue`
//     was excluded for the same reason and is now mapped: the nested call never
//     reaches the command log (the service logs only a command matching the top
//     of its stack), and a DIRECT addValue — idiomatic on Appium — was
//     producing no action row at all.
//   executeScript — Selenium's `until` polling fires it ~50ms; also recurses
//     because @wdio/elements uses executeScript inside captureActionSnapshot.
//     WDIO's user-facing `execute`/`executeAsync` are still captured.
//   $ / $$ / findElement(s) / getElement(s) — locator resolution fires on every
//     element access; high-frequency internal machinery, not a timeline step.
//   Passing expect-webdriverio matchers — never reach the command log (only
//     failures do, via the reporter); surfacing them is a per-adapter change.

export function mapCommandToAction(command: string): TraceAction | null {
  return ACTION_MAP[command] ?? mapAssertCommand(command)
}

/** The name a command goes by whichever adapter recorded it, as a trace's rows already do: `clickElement` is `click`, `get` is `url`. */
export function commonCommand(command: string): string {
  const action = mapCommandToAction(command)
  return (
    (action && COMMAND_BY_ACTION[`${action.class}.${action.method}`]) ?? command
  )
}

/** A raw protocol call, which is how Selenium for Python records one, holds its parameters in one object. */
function protocolParams(arg: unknown): {
  url?: unknown
  id?: unknown
  using?: unknown
  value?: unknown
} {
  return typeof arg === 'object' && arg !== null ? arg : {}
}

/** The address a command opened, or undefined for one that opens none. */
export function openedAddress(command: {
  command: string
  args?: unknown[]
}): string | undefined {
  const action = mapCommandToAction(command.command)
  if (action?.class !== 'Page' || !/^(navigate|goto)$/.test(action.method)) {
    return undefined
  }
  const first = command.args?.[0]
  const address = typeof first === 'string' ? first : protocolParams(first).url
  return typeof address === 'string' ? address : undefined
}

/**
 * Methods where the first positional argument should render as value= in the
 * transcript line (e.g. setValue, selectByVisibleText).
 */
export const FILL_METHODS = new Set(['fill', 'selectOption'])

/** What a title shows a call was made with: never an element reference, which changes every run. */
function titleArg(
  { method }: TraceAction,
  args: unknown[],
  params?: Record<string, unknown>
): unknown {
  const target = params?.selector ?? params?.locator
  // A call on an element already found takes only what to type, and the field says more.
  if (target !== undefined && FILL_METHODS.has(method)) {
    return target
  }
  const { url, id, using, value } = protocolParams(args[0])
  if (using) {
    return target ?? value
  }
  // A frame's `id` is its number.
  return url ?? (typeof id === 'string' ? target : (args[0] ?? target))
}

/** Whether a runner command is a wait the trace renders as one row. */
export function isWaitCommand(command: string): boolean {
  return isWaitAction(mapCommandToAction(command))
}

/** Runner commands that run on the test host and send the driver nothing. */
const HOST_ONLY_COMMANDS: ReadonlySet<string> = new Set([
  'pause',
  'debug',
  'call',
  'perform',
  'useCss',
  'useXpath'
])

/**
 * Whether a runner command holds the driver for as long as it runs. A wait does
 * not: the driver is idle between its polls, and each poll that goes through
 * the runner is a command of its own.
 */
export function occupiesDriver(command: string): boolean {
  return !HOST_ONLY_COMMANDS.has(command) && !isWaitCommand(command)
}

export const ASSERT_TITLE_VALUE_MAX = 40

/** A value as an assertion's title shows it: JSON, cut to 40 characters ending in `…`. */
export function assertTitleValue(value: unknown): string {
  let text: string
  if (typeof value === 'object' && value !== null) {
    try {
      text = JSON.stringify(value)
    } catch {
      text = String(value)
    }
  } else {
    text = typeof value === 'string' ? JSON.stringify(value) : String(value)
  }
  return text.length > ASSERT_TITLE_VALUE_MAX
    ? `${text.slice(0, ASSERT_TITLE_VALUE_MAX - 1)}…`
    : text
}

// The label mirrors the CALL the user wrote — its positional args
// (`assert.equal(a, b)`, `titleContains('x')`). The normalized actual/expected
// params drive the result diff, NOT the label: a single-arg assert like
// titleContains passes only the expected, so labelling it with the derived
// actual would misrepresent the call. Fall back to actual/expected only when
// no args survived (reader round-trips that dropped them).
function formatAssertTitle(
  action: TraceAction,
  args: unknown[],
  params?: Record<string, unknown>,
  command?: string
): string {
  const values =
    args.length > 0 ? args.slice(0, 2) : [params?.actual, params?.expected]
  const label = values
    .filter((value) => value !== undefined)
    .map(assertTitleValue)
    .join(', ')
  return `${command ?? `assert.${action.method}`}(${label})`
}

export function formatActionTitle(
  action: TraceAction,
  args: unknown[],
  params?: Record<string, unknown>,
  command?: string
): string {
  if (action.class === ASSERT_ACTION_CLASS) {
    return formatAssertTitle(action, args, params, command)
  }
  const firstArg = titleArg(action, args, params)
  if (firstArg === undefined) {
    return `${action.class}.${action.method}()`
  }
  const label =
    typeof firstArg === 'object' ? JSON.stringify(firstArg) : String(firstArg)
  return `${action.class}.${action.method}("${label}")`
}
