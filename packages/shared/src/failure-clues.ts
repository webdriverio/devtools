import { effectiveFailure, retriedRows } from './command-failure.js'
import { startOf } from './failure-clue-links.js'
import type { CommandLog } from './types.js'

/** The rows a test shows as failed: not the polls a passing wait retried past, nor the ones a failed wait holds. */
export function failedCommands(commands: readonly CommandLog[]): CommandLog[] {
  const retried = retriedRows(commands)
  return commands
    .filter(
      (command) =>
        command.parentId === undefined && effectiveFailure(command, retried)
    )
    .sort((a, b) => startOf(a) - startOf(b))
}

// Capitals only: a test can be titled "when signed in".
const GHERKIN_STEP = /^(Given|When|Then|And|But|\*)(?!\w)/

/** Whether a row's title is one step of a Cucumber scenario, not a test. */
export const isGherkinStep = (title: string): boolean =>
  GHERKIN_STEP.test(title)
