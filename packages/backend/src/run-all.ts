import {
  RERUN_SLOT,
  type RerunGroups,
  type RunnerRequestBody
} from '@wdio/devtools-shared'

import { suiteGreps } from './framework-filters.js'
import type { LaunchEntry } from './rerun-lanes.js'

/** The groups travel in the environment, where Linux takes 128 KB in one variable and Windows 32 KB in all. */
const MAX_GROUPS_LENGTH = process.platform === 'win32' ? 16_000 : 100_000

/** Run all as several processes of one runner, each with its share of the suites; undefined when one process runs them all. */
export function shareOut(
  payload: RunnerRequestBody
): LaunchEntry[][] | undefined {
  const { runAll, parallel = 1, parallelCommand, groups = [] } = payload
  if (
    !runAll ||
    !parallelCommand ||
    parallelCommand.includes(RERUN_SLOT.parallel)
  ) {
    return undefined
  }
  const processes = Math.min(parallel, groups.length)
  return processes > 1
    ? Array.from({ length: processes }, (_, i) => [
        { ...payload, share: `${i + 1}/${processes}` }
      ])
    : undefined
}

/** A WebdriverIO worker for each suite of the spec files that hold several, beside the other files; undefined when there is none to split. */
export function splitFiles(
  { groups = [], framework = '', parallel = 1 }: RunnerRequestBody,
  fileOf: (entry: RunnerRequestBody) => string | undefined
): RerunGroups | undefined {
  const options = { mocha: 'mochaOpts', jasmine: 'jasmineOpts' }[
    framework.toLowerCase()
  ]
  if (!options || parallel < 2) {
    return undefined
  }
  const titles = new Map<string, Set<string>>()
  for (const entry of groups.flat()) {
    const file = fileOf(entry)
    const title = entry.fullTitle || entry.label
    if (file && title) {
      titles.set(file, (titles.get(file) ?? new Set()).add(title))
    }
  }
  const split = [...titles]
    .filter(([, suites]) => suites.size > 1)
    .flatMap(([specFile, suites]) =>
      suiteGreps([...suites]).map((grep) => ({
        specFile,
        options: { [options]: { grep } }
      }))
    )
  const fits = Buffer.byteLength(JSON.stringify(split)) < MAX_GROUPS_LENGTH
  return split.length && fits ? { groups: split, others: true } : undefined
}
