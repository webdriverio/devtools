import * as fs from 'node:fs'
import * as path from 'node:path'
import { parse as parseStackTrace } from 'stacktrace-parser'
import {
  findTestDefinitions,
  isTemplateTitle,
  generateStableUid as generateStableUidByFileName,
  isUserCodeFrame,
  normalizeFilePath,
  serializeError,
  toError
} from '@wdio/devtools-core'
import { NIGHTWATCH_CONFIG_FILENAMES, RUNNER_ENV } from '@wdio/devtools-shared'
import { TEST_FILE_PATTERN, NIGHTWATCH_CONFIG_FLAGS } from '../constants.js'
import type {
  NightwatchTestCase,
  TestFileMetadata,
  StepLocation,
  TestRunnerId,
  TestStats
} from '../types.js'

// These three are pure re-exports — adapters use the core implementations
// directly, no wrapper logic. Single-line re-exports keep the indirection
// visible without introducing dummy variables.
export {
  deterministicUid,
  getCallSourceFromStack,
  resetSignatureCounters
} from '@wdio/devtools-core'

export function determineTestState(
  testcase: NightwatchTestCase
): 'passed' | 'failed' | 'skipped' {
  if (testcase.failed > 0 || testcase.errors > 0) {
    return 'failed'
  }
  if (testcase.passed === 0 && testcase.skipped > 0) {
    return 'skipped'
  }
  return 'passed'
}

/** What a finished testcase came to; what it failed with is kept on its test. */
export function readOutcome(
  test: TestStats,
  testcase: NightwatchTestCase
): 'passed' | 'failed' | 'skipped' {
  const state = determineTestState(testcase)
  if (state === 'failed' && testcase.lastError) {
    test.error = serializeError(toError(testcase.lastError))
  }
  return state
}

export function getTestIcon(state: TestStats['state']): string {
  return state === 'passed' ? '✅' : state === 'skipped' ? '⏭' : '❌'
}

export function incrementCounters(
  counters: { passCount: number; failCount: number; skipCount: number },
  state: TestStats['state']
): void {
  if (state === 'passed') {
    counters.passCount++
  } else if (state === 'skipped') {
    counters.skipCount++
  } else {
    counters.failCount++
  }
}

/** This adapter's runner identity. Both Nightwatch runners take the same
 *  locator dialect, but the id also picks the dashboard's run controls from
 *  shared's runner defaults, where the cucumber variant differs. */
export function nightwatchRunnerId(isCucumberRunner: boolean): TestRunnerId {
  return isCucumberRunner ? 'nightwatch-cucumber' : 'nightwatch'
}

export function buildPluginMetadataOptions(input: {
  isCucumberRunner: boolean
  configPath: string | undefined
  parallel?: number
  watch?: boolean
}) {
  return {
    framework: nightwatchRunnerId(input.isCucumberRunner),
    configFile: input.configPath,
    baseDir: process.cwd(),
    parallel: input.parallel,
    watch: input.watch
  }
}

/** Whether this process is the Nightwatch CLI: its entry script sits in the `bin` folder of the `nightwatch` package. */
export function isNightwatchCli(entry: string | undefined): boolean {
  if (!entry) {
    return false
  }
  try {
    const script = fs.realpathSync(entry)
    const pkgDir = path.dirname(path.dirname(script))
    const pkg = JSON.parse(
      fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')
    ) as { name?: unknown }
    return (
      path.basename(path.dirname(script)) === 'bin' && pkg.name === 'nightwatch'
    )
  } catch {
    // No such file, or no readable package.json above it: not the Nightwatch CLI.
    return false
  }
}

/** The CLI's own selection (specs, --tag, --env, ...) without --config, specs made absolute since the backend spawns from the config's directory. */
export function captureNightwatchSelection(
  argv: string[] = process.argv,
  cwd: string = process.cwd()
): string[] | undefined {
  if (!isNightwatchCli(argv[1])) {
    return undefined
  }
  const spec = (arg: string) => {
    const local = path.resolve(cwd, arg)
    return fs.existsSync(local) ? local : arg
  }
  const args: string[] = []
  const rest = argv.slice(2)
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]
    if (arg === '--') {
      args.push(arg, ...rest.slice(i + 1).map(spec))
      break
    }
    if (!arg.startsWith('-')) {
      args.push(spec(arg))
      continue
    }
    // Nightwatch parses argv with minimist and declares no boolean flags, so a flag takes the next bare word as its value.
    const next = rest[i + 1]
    const takesNext =
      !arg.includes('=') &&
      !arg.startsWith('--no-') &&
      next !== undefined &&
      !next.startsWith('-')
    const value = takesNext ? rest[++i] : undefined
    if (NIGHTWATCH_CONFIG_FLAGS.includes(arg.split('=')[0])) {
      continue
    }
    args.push(arg, ...(value === undefined ? [] : [value]))
  }
  return args.length ? args : undefined
}

/**
 * Generate stable UID for test/suite.
 * Accepts either (item: SuiteStats | TestStats) or (file: string, name: string).
 * Hashing is delegated to @wdio/devtools-core; this wrapper preserves the
 * dual-signature convenience used by the Nightwatch suite/test managers.
 */
type StableUidSource = { file?: string; fullTitle?: string; title?: string }
export function generateStableUid(
  itemOrFile: string | StableUidSource,
  name?: string
): string {
  let file: string, testName: string
  if (
    typeof itemOrFile === 'object' &&
    itemOrFile !== null &&
    name === undefined
  ) {
    file = itemOrFile.file || ''
    testName = String(itemOrFile.fullTitle || itemOrFile.title)
  } else {
    file = (itemOrFile as string) || ''
    testName = String(name || '')
  }
  return generateStableUidByFileName(file, testName)
}

/**
 * Find test file from stack trace.
 * Parses call stack to find the first frame that looks like a test file.
 */
export function findTestFileFromStack(): string | undefined {
  const stack = new Error().stack
  if (!stack) {
    return undefined
  }

  // Prefer a frame whose filename matches *.test.ts / *.spec.ts (strong
  // signal). Fall back to the first plain user-code frame so arbitrary
  // project layouts (e.g. Cucumber step files under `src/steps/`) still
  // surface their owning file instead of going undetected.
  const frames = parseStackTrace(stack)
  const preferred = frames.find(
    (f) => isUserCodeFrame(f) && TEST_FILE_PATTERN.test(f.file)
  )
  const frame = preferred ?? frames.find(isUserCodeFrame)
  if (!frame?.file) {
    return undefined
  }

  const filePath = normalizeFilePath(frame.file)
  return fs.existsSync(filePath) ? filePath : undefined
}

/**
 * Extract suite and test names — and their line numbers — from a test file.
 * Returns a TestFileMetadata object used to build `callSource` strings for
 * the TestLens eye-icon navigation.
 */
export function extractTestMetadata(filePath: string): TestFileMetadata {
  const defs = findTestDefinitions(filePath, {
    includeNightwatchObjectStyle: true
  })
  const firstSuite = defs.find((d) => d.kind === 'suite')
  const found = defs.filter((d) => d.kind === 'test')
  const tests = found.filter((d) => !isTemplateTitle(d.title))
  return {
    firstTestUnnamed: found.length > 0 && found[0] !== tests[0],
    suiteTitle: firstSuite?.title ?? null,
    suiteLine: firstSuite?.line ?? null,
    testNames: tests.map((t) => t.title),
    testLines: tests.map((t) => t.line)
  }
}

/**
 * Find test file by searching the workspace for a matching filename.
 * Used when the stack trace doesn't have the file yet (e.g. in beforeEach).
 */
export function findTestFileByName(
  filename: string,
  workspaceRoot?: string
): string | undefined {
  if (!filename || !workspaceRoot) {
    return undefined
  }

  const baseFilename = filename.replace(/\.[cm]?[jt]sx?$/, '')

  function searchDir(dir: string, depth = 0): string | undefined {
    if (depth > 5) {
      return undefined
    }
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const fullPath = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          const found = searchDir(fullPath, depth + 1)
          if (found) {
            return found
          }
        } else if (
          TEST_FILE_PATTERN.test(entry.name) &&
          entry.name.replace(TEST_FILE_PATTERN, '') === baseFilename
        ) {
          return fullPath
        }
      }
    } catch {
      // Permission denied or other error — skip
    }
    return undefined
  }

  return searchDir(workspaceRoot)
}

// ---------------------------------------------------------------------------
// Console / log helpers (used by SessionCapturer)
// ---------------------------------------------------------------------------

// Console helpers come from @wdio/devtools-core. `stripAnsiCodes` is the
// local name kept for backwards compatibility with existing import sites.
export {
  stripAnsi as stripAnsiCodes,
  detectLogLevel,
  createConsoleLogEntry
} from '@wdio/devtools-core'

export { chromeLogLevelToLogLevel } from '@wdio/devtools-core'

/** Derive a human-readable request type from URL and MIME type. */
export { getRequestType } from '@wdio/devtools-core'

// ---------------------------------------------------------------------------
// Cucumber helpers
// ---------------------------------------------------------------------------

/**
 * Parse a feature file for a given scenario in a single pass, returning:
 *  - `featureLine`  — 1-based line of the `Feature:` declaration
 *  - `scenarioLine` — 1-based line of the matching `Scenario:` block
 *  - `stepLines`    — 1-based line numbers for each step (for TestLens navigation)
 *  - `stepKeywords` — BDD keyword (Given/When/Then/And/But) for each step (for labels)
 */
function collectStepsAfterScenario(
  lines: string[],
  scenarioIndex: number,
  stepCount: number
): { stepLines: number[]; stepKeywords: string[] } {
  const stepRe = /^\s*(Given|When|Then|And|But)\s+/i
  const stepLines: number[] = []
  const stepKeywords: string[] = []
  for (
    let j = scenarioIndex + 1;
    j < lines.length && stepLines.length < stepCount;
    j++
  ) {
    if (/^\s*(?:Scenario:|Feature:)/i.test(lines[j])) {
      break
    }
    const m = stepRe.exec(lines[j])
    if (m) {
      stepLines.push(j + 1)
      stepKeywords.push(m[1])
    }
  }
  return { stepLines, stepKeywords }
}

export function parseCucumberScenario(
  featureContent: string,
  scenarioName: string,
  stepTexts: string[]
): {
  featureLine: number
  scenarioLine: number
  stepLines: number[]
  stepKeywords: string[]
} {
  const stepCount = stepTexts.length
  if (!featureContent) {
    return {
      featureLine: 1,
      scenarioLine: 1,
      stepLines: [],
      stepKeywords: Array<string>(stepCount).fill('')
    }
  }
  const lines = featureContent.split('\n')
  let featureLine = 1
  let scenarioLine = 1
  let stepLines: number[] = []
  let stepKeywords: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const lineNum = i + 1
    if (featureLine === 1 && /^\s*Feature:/i.test(line)) {
      featureLine = lineNum
      continue
    }
    if (/^\s*Scenario:/i.test(line) && line.includes(scenarioName)) {
      scenarioLine = lineNum
      const collected = collectStepsAfterScenario(lines, i, stepCount)
      stepLines = collected.stepLines
      stepKeywords = collected.stepKeywords
      break
    }
  }
  while (stepKeywords.length < stepCount) {
    stepKeywords.push('')
  }
  return { featureLine, scenarioLine, stepLines, stepKeywords }
}

/** Maps Cucumber parameter type placeholder names to their regex equivalents. */
const CUCUMBER_TYPE_PATTERNS: Record<string, string> = {
  int: '-?\\d+',
  float: '-?\\d+(?:\\.\\d+)?',
  string: '(?:"[^"]*"|\'[^\']*\')',
  word: '\\S+'
}

/**
 * Convert a Cucumber expression pattern to a regular expression and test it
 * against the given step text. Handles {int}, {float}, {string}, {word}, and
 * arbitrary {type} placeholders.
 */
function matchesCucumberExpression(pattern: string, text: string): boolean {
  if (pattern === text) {
    return true
  }
  const regexSource = pattern
    .split(/(\{[^}]*\})/)
    .map((part, idx) => {
      if (idx % 2 === 1) {
        const type = part.slice(1, -1)
        return CUCUMBER_TYPE_PATTERNS[type] ?? '[\\s\\S]+'
      }
      return part.replace(/[|\\{}()[\]^$+*?.]/g, '\\$&')
    })
    .join('')
  try {
    return new RegExp(`^${regexSource}$`).test(text)
  } catch {
    return false
  }
}

/**
 * Find the file and 1-based line number of the step definition that matches
 * the given step text. Searches the provided step definition files in order.
 * Handles both string/Cucumber-expression patterns and regex literals.
 */
export function findStepDefinitionLine(
  stepDefFiles: Array<{ filePath: string; content: string }>,
  stepText: string
): StepLocation | null {
  const stepDefRe = /(?:Given|When|Then|And|But)\s*\(/i

  for (const { filePath, content } of stepDefFiles) {
    const lines = content.split('\n')
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      if (!stepDefRe.test(line)) {
        continue
      }

      // String / Cucumber-expression: Given('pattern', ...) or Given("pattern", ...)
      const literalMatch = line.match(
        /(?:Given|When|Then|And|But)\s*\(\s*(['"`])(.*?)\1/i
      )
      if (literalMatch) {
        if (matchesCucumberExpression(literalMatch[2], stepText)) {
          return { filePath, line: i + 1 }
        }
        continue
      }

      // Regex literal: Given(/pattern/flags, ...)
      const regexMatch = line.match(
        /(?:Given|When|Then|And|But)\s*\(\s*\/(.+?)\/([gimy]*)/i
      )
      if (regexMatch) {
        try {
          if (new RegExp(regexMatch[1], regexMatch[2]).test(stepText)) {
            return { filePath, line: i + 1 }
          }
        } catch {
          // invalid regex — skip
        }
      }
    }
  }
  return null
}

export { isPortInUse, findFreePort } from '@wdio/devtools-core'

export function resolveNightwatchConfig(): string | undefined {
  // Prefer the config explicitly passed via -c / --config to avoid picking up
  // an unrelated config file that happens to sit higher in the directory tree.
  const configFlagIdx = process.argv.findIndex(
    (arg) => arg === '--config' || arg === '-c'
  )
  if (configFlagIdx !== -1 && process.argv[configFlagIdx + 1]) {
    const argvConfig = process.argv[configFlagIdx + 1]
    const resolved = path.isAbsolute(argvConfig)
      ? argvConfig
      : path.resolve(process.cwd(), argvConfig)
    if (fs.existsSync(resolved)) {
      return resolved
    }
  }

  // A worker thread has none of the runner's arguments, so it reads what the runner found before it looks for one itself.
  const inherited = process.env[RUNNER_ENV.NIGHTWATCH_CONFIG]
  if (inherited && fs.existsSync(inherited)) {
    return inherited
  }

  // Fallback: walk up the directory tree
  let dir = process.cwd()
  const root = path.parse(dir).root
  while (dir && dir !== root) {
    for (const file of NIGHTWATCH_CONFIG_FILENAMES) {
      const candidate = path.join(dir, file)
      if (fs.existsSync(candidate)) {
        return candidate
      }
    }
    const parent = path.dirname(dir)
    if (parent === dir) {
      break
    }
    dir = parent
  }
  return undefined
}
