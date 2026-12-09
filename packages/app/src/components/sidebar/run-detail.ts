import type { Metadata, RunnerRequestBody } from '@wdio/devtools-shared'
import {
  getConfigPath,
  getFramework,
  getLaunchCommand,
  getRerunCommand
} from './runnerCapabilities.js'
import type { TestEntry, TestRunDetail } from './types.js'

/** The entry with this uid anywhere in the tree, the filter notwithstanding. */
export function findEntry(
  entries: readonly TestEntry[],
  uid: string
): TestEntry | undefined {
  for (const entry of entries) {
    if (entry.uid === uid) {
      return entry
    }
    const child = findEntry(entry.children ?? [], uid)
    if (child) {
      return child
    }
  }
  return undefined
}

/** What launching this entry sends, as its own row's run button would. */
export function runDetailOf(entry: TestEntry): TestRunDetail {
  return {
    uid: entry.uid,
    entryType: entry.type,
    specFile: entry.specFile,
    fullTitle: entry.fullTitle,
    label: entry.label,
    callSource: entry.callSource,
    featureFile: entry.featureFile,
    featureLine: entry.featureLine,
    suiteType: entry.suiteType
  }
}

/** The spec file an entry runs: its own, or the file its call site names. */
export function specFileOf(detail: TestRunDetail): string | undefined {
  if (detail.specFile) {
    return detail.specFile
  }
  const source = detail.callSource
  if (source?.startsWith('file://')) {
    try {
      return new URL(source).pathname
    } catch {
      return source
    }
  }
  return source?.match(/^(.*?):\d+:\d+$/)?.[1] || source
}

/** The run request for an entry, with the launch settings the run's metadata carries. */
export function runPayload(
  metadata: Metadata | undefined,
  detail: TestRunDetail,
  runAll: boolean
): RunnerRequestBody {
  return {
    ...detail,
    runAll,
    framework: getFramework(metadata),
    configFile: getConfigPath(metadata),
    rerunCommand: getRerunCommand(metadata),
    launchCommand: getLaunchCommand(metadata)
  }
}
