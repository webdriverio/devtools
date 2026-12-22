#!/usr/bin/env node
// The bin is its own tsup entry that nothing imports, so this body never lands in a shared chunk.
import { runTraceSummary } from './trace-summary-cli.js'

runTraceSummary(process.argv.slice(2), {
  cwd: process.cwd(),
  write: (text) => process.stdout.write(text),
  writeError: (text) => process.stderr.write(text)
}).then(
  (code) => {
    process.exitCode = code
  },
  (error: unknown) => {
    process.stderr.write(
      `wdio-trace-summary could not finish: ${(error as Error).stack ?? String(error)}\n`
    )
    process.exitCode = 1
  }
)
