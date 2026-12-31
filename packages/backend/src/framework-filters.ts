import type { RunnerRequestBody } from '@wdio/devtools-shared'

/**
 * Escape a test name for a grep-style rerun filter. These values are compiled
 * as a regex (mocha's `grep()` does `new RegExp(str)`; cucumber's `--name` and
 * jasmine's `grep` are documented as string-or-regexp), so a title carrying
 * `()`, `[]` or `.` matches something other than itself — usually nothing, and
 * the rerun then silently runs no tests.
 */
export function escapeFilterRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Grep pattern for a mocha/jasmine rerun, built from WDIO's `fullTitle`.
 *
 * Mocha matches the filter against its own SPACE-joined full title
 * ("Login (failing) asserts the flash"), while `@wdio/mocha-framework` reports
 * ancestry DOT-joined ("Login (failing).asserts the flash"), so a separator
 * has to accept either form. Everything else is escaped: an unescaped `(` from
 * a suite title like "Login (failing)" opens a capture group and the pattern
 * then matches a string no test is named, so the runner filters everything out
 * and reports the spec as skipped.
 */
export function buildTitleGrep(fullTitle: string): string {
  return escapeFilterRegex(fullTitle).replace(/\\\./g, '[.\\s]')
}

export type FilterBuilder = (ctx: {
  specArg?: string
  payload: RunnerRequestBody
}) => string[]

// Each runner's filter builder is a named const — `getFilterBuilder` dispatches
// via an explicit `switch` over the (untrusted) runner-id string instead of a
// table lookup. This closes CodeQL's `unvalidated-dynamic-method-call`
// finding: the call site sees a closed set of statically-known callables.

const buildCucumberFilters: FilterBuilder = ({ specArg, payload }) => {
  const filters: string[] = []

  // Feature-level suites run the entire feature file
  if (payload.suiteType === 'feature' && specArg) {
    const featureFile = specArg.split(':')[0]
    filters.push('--spec', featureFile)
    return filters
  }

  // Priority 1: feature file with line number for exact scenario targeting
  // (works for examples). Note: Cucumber scenarios are type 'suite', not 'test'.
  if (payload.featureFile && payload.featureLine) {
    filters.push('--spec', `${payload.featureFile}:${payload.featureLine}`)
    return filters
  }

  // Priority 2: specific test reruns with an example row number use an
  // exact regex match.
  if (payload.entryType === 'test' && payload.fullTitle) {
    // Cucumber fullTitle format: "1: Scenario name" or "2: Scenario name".
    // Avoid ReDoS by removing ambiguous \s* before .* — use string ops instead.
    const colonIndex = payload.fullTitle.indexOf(':')
    if (colonIndex > 0) {
      const rowNumber = payload.fullTitle.substring(0, colonIndex)
      const scenarioName = payload.fullTitle.substring(colonIndex + 1).trim()
      if (/^\d+$/.test(rowNumber)) {
        if (specArg) {
          filters.push('--spec', specArg)
        }
        filters.push(
          '--cucumberOpts.name',
          `^${rowNumber}:\\s*${escapeFilterRegex(scenarioName)}$`
        )
        return filters
      }
    }
    // No row number — plain name filter
    if (specArg) {
      filters.push('--spec', specArg)
    }
    filters.push('--cucumberOpts.name', payload.fullTitle.trim())
    return filters
  }

  // Suite-level rerun
  if (specArg) {
    filters.push('--spec', specArg)
  }
  return filters
}

const buildMochaFilters: FilterBuilder = ({ specArg, payload }) => {
  const filters: string[] = []
  if (specArg) {
    filters.push('--spec', specArg)
  }
  if (payload.fullTitle) {
    filters.push('--mochaOpts.grep', buildTitleGrep(payload.fullTitle))
  }
  return filters
}

const buildJasmineFilters: FilterBuilder = ({ specArg, payload }) => {
  const filters: string[] = []
  if (specArg) {
    filters.push('--spec', specArg)
  }
  if (payload.fullTitle) {
    filters.push('--jasmineOpts.grep', buildTitleGrep(payload.fullTitle))
  }
  return filters
}

// Nightwatch CLI: positional spec file + optional --testcase filter
const buildNightwatchFilters: FilterBuilder = ({ specArg, payload }) => {
  const filters: string[] = []
  if (specArg) {
    // Nightwatch doesn't support file:line — strip any trailing line number
    filters.push(specArg.split(':')[0])
  }
  if (payload.entryType === 'test' && payload.label) {
    filters.push('--testcase', payload.label)
  }
  return filters
}

// Nightwatch + Cucumber: feature files are resolved via the config's
// feature_path. Never pass .feature files as positional args — Nightwatch
// rejects them. Nightwatch forwards --name and --tags to underlying Cucumber.
const buildNightwatchCucumberFilters: FilterBuilder = ({ payload }) => {
  const filters: string[] = []
  // Only pass --name for scenario-level reruns. Feature/file-level suites
  // (suiteType === 'feature') run all their scenarios, so no --name filter.
  const isFeatureLevel = payload.suiteType === 'feature' || payload.runAll
  if (!isFeatureLevel && payload.fullTitle) {
    // Wrap as an anchored exact regex so "Scenario A" never also matches
    // "Scenario A-1" (Cucumber treats --name as a regex).
    const escaped = escapeFilterRegex(payload.fullTitle)
    filters.push('--name', `^${escaped}$`)
  }
  return filters
}

const DEFAULT_FILTERS: FilterBuilder = ({ specArg }) =>
  specArg ? ['--spec', specArg] : []

/**
 * Resolve the filter builder for a given runner, falling back to spec-only.
 *
 * Takes `string | undefined` (not `TestRunnerId`) so callers can pass the
 * raw HTTP-payload value without a cast. The switch enumerates every
 * supported runner explicitly — closes CodeQL's
 * `js/unvalidated-dynamic-method-call` finding at the call site.
 */
export function getFilterBuilder(runnerId: string | undefined): FilterBuilder {
  switch (runnerId) {
    case 'cucumber':
      return buildCucumberFilters
    case 'mocha':
      return buildMochaFilters
    case 'jasmine':
      return buildJasmineFilters
    case 'nightwatch':
      return buildNightwatchFilters
    case 'nightwatch-cucumber':
      return buildNightwatchCucumberFilters
    default:
      return DEFAULT_FILTERS
  }
}

/** What the run that started the backend was launched with, which Run all replays. */
export interface RunAllSelection {
  wdioSpecs: string[]
  nightwatchArgs: string[]
}

const NIGHTWATCH_WORKERS = /^--(workers|parallel|serial)(=|$)/

/** Nightwatch's arguments with how many files run at once in place of what they said: given twice, a number becomes a list. */
function nightwatchWorkers(
  args: readonly string[],
  flags: readonly string[]
): string[] {
  const kept = args.filter(
    (arg, i) =>
      !NIGHTWATCH_WORKERS.test(arg) &&
      !(/^\d+$/.test(arg) && NIGHTWATCH_WORKERS.test(args[i - 1] ?? ''))
  )
  return [...flags, ...kept]
}

/** The arguments that scope Run all to that selection, `parallel` files or features at once when it is given, in the runner's own CLI form. */
export function runAllFilters(
  runnerId: string | undefined,
  selection: RunAllSelection,
  parallel?: number
): string[] {
  const { nightwatchArgs, wdioSpecs } = selection
  switch (runnerId) {
    case 'nightwatch':
      return parallel
        ? nightwatchWorkers(nightwatchArgs, [
            parallel > 1 ? `--workers=${parallel}` : '--serial'
          ])
        : [...nightwatchArgs]
    case 'nightwatch-cucumber':
      return parallel
        ? nightwatchWorkers(
            nightwatchArgs,
            parallel > 1 ? [`--parallel=${parallel}`] : []
          )
        : [...nightwatchArgs]
    default:
      return [
        ...(parallel ? ['--maxInstances', String(parallel)] : []),
        ...wdioSpecs.flatMap((spec) => ['--spec', spec])
      ]
  }
}

/**
 * The runner options that pick a rerun's tests, for a rerun run warm in a worker started with its spec file, or
 * undefined for a runner whose filter cannot be set that way.
 */
export function warmFilterArgs(
  runnerId: string | undefined,
  payload: RunnerRequestBody
): Record<string, unknown> | undefined {
  const grep = payload.fullTitle ? buildTitleGrep(payload.fullTitle) : undefined
  switch (runnerId) {
    case 'mocha':
      return grep ? { mochaOpts: { grep } } : {}
    case 'jasmine':
      return grep ? { jasmineOpts: { grep } } : {}
    default:
      return undefined
  }
}

/** Matches a title whole. A test's full title starts at its outermost suite; a suite's own can follow those around it. */
export function wholeTitle(
  pattern: string,
  { entryType, fullTitle }: RunnerRequestBody
): string {
  const isTest = entryType === 'test'
  // Some runners put a space before the first name.
  const start = isTest && fullTitle ? '^\\s*' : '(?:^|\\s)'
  return `${start}${pattern}${isTest ? '$' : '(?:\\s|$)'}`
}

/** So that `Cart` does not also run the `Cart total` another worker has. */
function withoutLonger(fullTitle: string, beside: readonly string[]): string {
  const longer = beside
    .filter((title) => title.startsWith(`${fullTitle} `))
    .map((title) => `(?!${buildTitleGrep(title)}(?:\\s|$))`)
  return `${longer.join('')}${buildTitleGrep(fullTitle)}`
}

/** A pattern for each of a spec file's suites. Every test of the file matches exactly one: the last also takes what none of them names, such as a suite written since. */
export function suiteGreps(titles: readonly string[]): string[] {
  const own = titles.map((title) => `${withoutLonger(title, titles)}(?:\\s|$)`)
  const others = own.slice(0, -1)
  return [
    ...others.map((pattern) => `^\\s*${pattern}`),
    `^(?!\\s*(?:${others.join('|')}))`
  ]
}

/** The runner options with which one WebdriverIO worker runs these tests of its spec file, none of those `beside` them; none at all run the whole file. */
export function groupFilterArgs(
  runnerId: string | undefined,
  entries: readonly RunnerRequestBody[],
  beside: readonly string[] = []
): Record<string, unknown> {
  const framework = (runnerId ?? '').toLowerCase()
  if (framework === 'cucumber') {
    const lines = entries.map(
      ({ suiteType, featureFile, featureLine, callSource }) => {
        if (suiteType === 'feature') {
          return undefined
        }
        return featureFile && featureLine
          ? `${featureFile}:${featureLine}`
          : callSource?.match(/^.+\.feature:\d+$/)?.[0]
      }
    )
    return lines.every(Boolean)
      ? { cucumberFeaturesWithLineNumbers: lines }
      : {}
  }
  if (!entries.every(({ fullTitle }) => fullTitle)) {
    return {}
  }
  const grep = entries
    .map((entry) =>
      wholeTitle(withoutLonger(entry.fullTitle ?? '', beside), entry)
    )
    .join('|')
  switch (framework) {
    case 'mocha':
      return { mochaOpts: { grep } }
    case 'jasmine':
      return { jasmineOpts: { grep } }
    default:
      return {}
  }
}
