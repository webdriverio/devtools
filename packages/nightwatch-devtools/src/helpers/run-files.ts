import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

/** The settings and arguments that say which tests Nightwatch runs. */
interface RunSettings {
  test_runner?: {
    type?: string
    options?: {
      feature_path?: string | string[]
      tags?: unknown
      name?: unknown
    }
  }
}
interface RunArgs {
  testcase?: string
  tags?: unknown
  name?: unknown
}

/** What Nightwatch's command line asks for a run's files right after the `before` hook. */
interface TestRunner {
  readTestSource(settings: RunSettings, argv?: RunArgs): Promise<string[]>
}

const RUNNER_MODULE = path.join('nightwatch', 'lib', 'runner', 'runner.js')

/** Nightwatch's own runner, which the process that runs it has loaded; it exports none. */
function loadedRunner(): TestRunner | undefined {
  const { cache } = createRequire(import.meta.url)
  const file = Object.keys(cache).find((key) => key.endsWith(RUNNER_MODULE))
  return file ? (cache[file]?.exports as TestRunner | undefined) : undefined
}

/** The feature files of a Cucumber run, whose listed files are its step definitions; none where a filter picks scenarios. */
function featureFiles(
  {
    feature_path: paths = [],
    tags,
    name
  }: NonNullable<NonNullable<RunSettings['test_runner']>['options']>,
  argv: RunArgs
): string[] {
  if (tags || name || argv.tags || argv.name) {
    return []
  }
  return [paths].flat().flatMap((given) => {
    const isFolder = fs
      .statSync(given, { throwIfNoEntry: false })
      ?.isDirectory()
    const pattern = isFolder ? path.join(given, '**', '*.feature') : given
    return (
      fs
        .globSync(pattern.replace(/\\/g, '/'))
        // The way Cucumber names a feature in what it reports.
        .map((file) => path.relative(process.cwd(), path.resolve(file)))
    )
  })
}

/** Calls back with the files of the run once Nightwatch has listed them, unless a filter leaves out some of their tests. */
export function onRunFiles(
  found: (files: string[]) => void,
  runner: TestRunner | undefined = loadedRunner()
): void {
  if (typeof runner?.readTestSource !== 'function') {
    return
  }
  const read = runner.readTestSource
  runner.readTestSource = async (settings, argv = {}) => {
    const listed = await read.call(runner, settings, argv)
    const { type, options = {} } = settings.test_runner ?? {}
    const files = type === 'cucumber' ? featureFiles(options, argv) : listed
    if (files.length && !argv.testcase) {
      found(files)
    }
    return listed
  }
}
