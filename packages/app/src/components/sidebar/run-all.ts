import {
  runPayload,
  type Metadata,
  type RunnerOptions,
  type RunnerRequestBody
} from '@wdio/devtools-shared'

import { RUN_ALL_UID } from './constants.js'
import { rootSpecFile } from './file-rows.js'
import { suitesAtOnce } from './parallel.js'
import { runDetailOf } from './run-detail.js'
import type { TestEntry } from './types.js'

/** pytest names a module by its path from the folder it runs in, with forward slashes on every system. */
export function isPytestModule(root: TestEntry): boolean {
  const file = rootSpecFile(root)?.replace(/\\/g, '/')
  return file === root.label || !!file?.endsWith(`/${root.label}`)
}

/** The suites that can run beside each other. A pytest module is only a file's row: its classes can, and its own tests together. */
export function suitesOf(root: TestEntry): TestEntry[] {
  if (!isPytestModule(root)) {
    return [root]
  }
  const classes = root.children.filter(({ type }) => type === 'suite')
  return classes.length < root.children.length ? [...classes, root] : classes
}

/** The request that runs everything, several suites at once with the Parallel switch on. A phone whose config sets no number runs as it was launched. */
export function runAllRequest(
  metadata: Metadata | undefined,
  roots: readonly TestEntry[]
): RunnerRequestBody {
  const everything = runPayload(
    metadata,
    { uid: RUN_ALL_UID, entryType: 'suite' },
    true
  )
  const { parallel: asked } = (metadata?.options ?? {}) as RunnerOptions
  if (metadata?.device && asked === undefined) {
    return everything
  }
  const parallel = suitesAtOnce(metadata)
  const suites = parallel > 1 ? roots.flatMap(suitesOf) : []
  return {
    ...everything,
    parallel,
    ...(suites.length && {
      groups: suites.map((suite) => [
        { ...runDetailOf(suite), specFile: rootSpecFile(suite) }
      ])
    })
  }
}
