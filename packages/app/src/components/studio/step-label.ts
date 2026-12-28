import type { CommandLog } from '@wdio/devtools-shared'

import { rowLabel } from '../workbench/actionItems/target.js'

/** An assertion as a trace titles it: `Expect.toHaveText("Welcome")`. */
const ASSERTED = /^((?:Assert|Expect|Verify)\.[\w.]+)\(([\s\S]*)\)$/

/** What a step did, and what with, in one line. */
export function stepText(command: CommandLog): string {
  const label = rowLabel(command)
  const [, name = label.name, values] = ASSERTED.exec(label.name) ?? []
  return [name, label.target, values].filter(Boolean).join(' ')
}
