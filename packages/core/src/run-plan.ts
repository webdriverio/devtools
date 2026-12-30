import fs from 'node:fs'

import type { RunPlanWsPayload } from '@wdio/devtools-shared'

import { findLoops, withoutComments } from './loop-sizes.js'
import { definitionsIn } from './test-discovery.js'

const FEATURE_FILE = /\.feature(\.md)?$/
const STEP = /^(Given|When|Then|And|But|\*)\s/
const BLOCK =
  /^(Feature|Rule|Background|Scenario Outline|Scenario Template|Scenario|Example|Examples|Scenarios):/

/** The steps a feature file runs: each scenario's own and its backgrounds', once per row of an outline. */
function countSteps(source: string): number {
  let total = 0
  let fence: string | undefined
  let block = ''
  const background = { feature: 0, rule: 0 }
  let inRule = false
  let scenario = { steps: 0, rows: 0, outline: false }
  const close = () => {
    const own = scenario.steps + background.feature + background.rule
    total += scenario.steps ? own * (scenario.outline ? scenario.rows : 1) : 0
    scenario = { steps: 0, rows: 0, outline: false }
  }
  for (const raw of source.split('\n')) {
    const line = raw.trim()
    const quotes = ['"""', '```'].find((mark) => line.startsWith(mark))
    if (fence || quotes) {
      // A docstring's text starts nothing.
      fence =
        fence === undefined ? quotes : quotes === fence ? undefined : fence
      continue
    }
    const keyword = BLOCK.exec(line)?.[1]
    if (keyword) {
      block = keyword
      if (keyword === 'Examples' || keyword === 'Scenarios') {
        // Its first row names the columns.
        scenario.rows--
        continue
      }
      close()
      if (keyword === 'Rule') {
        inRule = true
        background.rule = 0
      }
      scenario.outline = keyword.startsWith('Scenario ')
    } else if (STEP.test(line)) {
      if (block === 'Background') {
        background[inRule ? 'rule' : 'feature']++
      } else {
        scenario.steps++
      }
    } else if (
      line.startsWith('|') &&
      (block === 'Examples' || block === 'Scenarios')
    ) {
      scenario.rows++
    }
  }
  close()
  return total
}

/** A test inside a loop over a spelled-out list counts once for each of its items. */
function countDefinitions(text: string): number {
  const source = withoutComments(text)
  const loops = findLoops(source)
  return definitionsIn(source, { includeNightwatchObjectStyle: true })
    .filter(({ kind }) => kind === 'test')
    .map(({ at }) =>
      loops
        .filter(({ from, to }) => from <= at && at <= to)
        .reduce((times, loop) => times * loop.times, 1)
    )
    .reduce((sum, times) => sum + times, 0)
}

function countTests(file: string): number {
  try {
    const source = fs.readFileSync(file, 'utf-8')
    return FEATURE_FILE.test(file)
      ? countSteps(source)
      : countDefinitions(source)
  } catch {
    return 0
  }
}

/** Counts the tests of a run's spec files by reading them, so a loop over a list made as it runs counts once until its file runs. */
export function planOf(files: Iterable<string>): RunPlanWsPayload {
  return {
    files: Object.fromEntries(
      [...new Set(files)].map((file) => [file, countTests(file)])
    )
  }
}
