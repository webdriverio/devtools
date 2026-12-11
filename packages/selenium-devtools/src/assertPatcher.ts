import logger from '@wdio/logger'
import {
  patchNodeAssert as patchNodeAssertCore,
  resolveAssertTargetFromArgs,
  type CapturedAssert
} from '@wdio/devtools-core'
import { selectorForElement } from './helpers/element-locators.js'
import type { CapturedCommand } from './types.js'

const log = logger('@wdio/selenium-devtools:assertPatcher')

/**
 * The element an assert was about. A Selenium test asserts on a value it read
 * out of the page (`assert.equal(await el.getText(), …)`), so the target is
 * recovered from the args by core's value-provenance registry; the handle map
 * is the Selenium-only addition, for an element passed straight to the assert.
 */
export function resolveAssertTarget(args: unknown[]): string | undefined {
  return resolveAssertTargetFromArgs(args, selectorForElement)
}

/** A captured assertion in selenium's wider `CapturedCommand` shape, with the `fromElement: false` bookkeeping field. */
export function toCapturedCommand(cmd: CapturedAssert): CapturedCommand {
  return {
    ...cmd,
    // An assert is instantaneous, so its capture timestamp is also its start
    // — matching what core's own capturedAssertToCommandLog does.
    startTime: cmd.timestamp,
    rawResult: undefined,
    fromElement: false
  }
}

/**
 * Selenium-specific wrapper around the core `patchNodeAssert`, routing its
 * logger through the adapter's namespace.
 */
export function patchNodeAssert(
  onCommand: (cmd: CapturedCommand) => void,
  isActive: () => boolean
): boolean {
  return patchNodeAssertCore(
    (cmd: CapturedAssert) => onCommand(toCapturedCommand(cmd)),
    (level, message) => log[level](message),
    resolveAssertTarget,
    isActive
  )
}
