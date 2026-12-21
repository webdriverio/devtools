#!/usr/bin/env node
import process from 'node:process'
import { DiagConsoleLogger, DiagLogLevel, diag } from '@opentelemetry/api'
import { describe } from './artifact-sources.js'
import { CLI_USAGE, isBrowserFetchable, parseCliArgs } from './cli-args.js'
import { loadManifests } from './load-manifests.js'
import { pushManifests } from './push.js'

function reportProblems(header: string, items: string[]): void {
  process.stderr.write(
    `wdio-otel: ${header}\n${items.map((item) => `  - ${item}\n`).join('')}`
  )
}

async function main(argv: string[]): Promise<number> {
  const args = parseCliArgs(argv)
  if (args.help) {
    process.stdout.write(CLI_USAGE)
    return 0
  }
  if (args.artifactBaseUrl && !isBrowserFetchable(args.artifactBaseUrl)) {
    process.stderr.write(
      `wdio-otel: --artifact-base-url ${args.artifactBaseUrl} is not http(s), so artifact links are recorded but a browser cannot open them for replay\n`
    )
  }
  const { loaded, problems, skipped } = loadManifests(args.manifests)
  for (const message of skipped) {
    process.stderr.write(`wdio-otel: ${message}\n`)
  }
  if (problems.length > 0) {
    reportProblems(`nothing pushed, ${problems.length} problem(s):`, problems)
    return 1
  }
  if (loaded.length === 0 && skipped.length > 0) {
    process.stderr.write(
      `wdio-otel: nothing pushed; all ${skipped.length} manifest(s) are newer than this reader\n`
    )
    return 1
  }
  if (args.consoleMessages && !args.traceZips) {
    process.stderr.write(
      'wdio-otel: --console-messages has no effect without --trace-zips\n'
    )
  }
  const { summary, unreadable } = await pushManifests({
    manifests: loaded,
    runId: args.runId,
    artifactBaseUrl: args.artifactBaseUrl,
    traceZips: args.traceZips,
    consoleMessages: args.consoleMessages,
    ignoreParentSampling: args.ignoreParentSampling,
    dryRun: args.dryRun,
    warn: (message) => process.stderr.write(`wdio-otel: ${message}\n`)
  })
  process.stdout.write(`wdio-otel: ${summary}\n`)
  return unreadable.length > 0 ? 1 : 0
}

diag.setLogger(new DiagConsoleLogger(), DiagLogLevel.WARN)

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code
  },
  (error: unknown) => {
    process.stderr.write(`wdio-otel: ${describe(error)}\n`)
    process.exitCode = 1
  }
)
