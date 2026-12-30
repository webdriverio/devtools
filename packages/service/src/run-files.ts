import fs from 'node:fs'
import path from 'node:path'

import { planOf } from '@wdio/devtools-core'
import type { RunPlanWsPayload } from '@wdio/devtools-shared'

/** What WebdriverIO's parsed config says about which tests a run has. `spec`, `suite`, `shard` and `watch` come from its command line. */
export interface RunFilesConfig {
  rootDir?: string
  specs?: (string | string[])[]
  exclude?: string[]
  suites?: Record<string, (string | string[])[]>
  suite?: string[]
  spec?: string[]
  shard?: { total: number }
  watch?: boolean
  mochaOpts?: { grep?: unknown; fgrep?: unknown; invert?: unknown }
  jasmineOpts?: { grep?: unknown; invertGrep?: unknown }
  cucumberOpts?: { tags?: unknown; name?: unknown }
}

interface CapabilityFiles {
  'wdio:specs'?: (string | string[])[]
  'wdio:exclude'?: string[]
}

/** `login.e2e.ts:12` picks the test at that line. */
const LINE = /\.\w+:\d/

/** Whether the config picks tests by name. Mocha lets `fgrep` replace a `grep`, and `invert` turns one around. */
export function filtersByName({
  mochaOpts,
  jasmineOpts
}: RunFilesConfig): boolean {
  return Boolean(
    mochaOpts?.grep ||
    mochaOpts?.fgrep ||
    mochaOpts?.invert ||
    jasmineOpts?.grep ||
    jasmineOpts?.invertGrep
  )
}

/** Whether a filter leaves out tests that the spec files hold. */
function isFiltered({
  shard,
  mochaOpts,
  jasmineOpts,
  cucumberOpts,
  specs = []
}: RunFilesConfig): boolean {
  const name = cucumberOpts?.name
  return Boolean(
    (shard && shard.total > 1) ||
    filtersByName({ mochaOpts, jasmineOpts }) ||
    cucumberOpts?.tags ||
    (Array.isArray(name) ? name.length : name) ||
    specs.flat().some((spec) => LINE.test(spec))
  )
}

function filesOf(patterns: (string | string[])[], rootDir: string): string[] {
  return patterns.flat().flatMap((pattern) => {
    const file = path.resolve(rootDir, pattern)
    return fs.existsSync(file)
      ? [file]
      : fs
          .globSync(pattern.replace(/\\/g, '/'), { cwd: rootDir })
          .map((found) => path.resolve(rootDir, found))
  })
}

/** How many tests each spec file of the run holds; undefined when a filter makes that unknown, or it goes on for as long as it is watched. */
export function planRun(
  config: RunFilesConfig | undefined,
  caps: unknown
): RunPlanWsPayload | undefined {
  // A watched run is never over.
  if (!config?.specs || config.watch || isFiltered(config)) {
    return undefined
  }
  const { rootDir = process.cwd(), specs, suites = {}, suite = [] } = config
  const own = suite.length
    ? [
        ...(config.spec?.length ? specs : []),
        ...suite.flatMap((name) => suites[name] ?? [])
      ]
    : specs
  const excluded = (config.exclude ?? []).filter((entry) => !suites[entry])
  const capabilities = (Array.isArray(caps) ? caps : [{}]) as CapabilityFiles[]
  return planOf(
    capabilities.flatMap((cap) => {
      const ownSpecs =
        config.spec?.length || suite.length ? own : (cap['wdio:specs'] ?? own)
      const without = [...excluded, ...(cap['wdio:exclude'] ?? [])]
      const left = new Set(filesOf(without, rootDir))
      return filesOf(ownSpecs, rootDir).filter(
        (file) =>
          !left.has(file) &&
          // A bare word leaves out every path that holds it.
          !without.some((word) => !/[/*.]/.test(word) && file.includes(word))
      )
    })
  )
}
