import {
  REUSE_ENV,
  type RerunGroup,
  type RerunGroups
} from '@wdio/devtools-shared'

import { filtersByName, type RunFilesConfig } from './run-files.js'
import type { ExtendedCapabilities } from './types.js'

type MatchCapabilities = ExtendedCapabilities & {
  alwaysMatch?: WebdriverIO.Capabilities
}

/** Whether this run says itself which tests a file, a browser or a session gets, which a split would undo. */
function picksItsOwn(
  { specs = [], mochaOpts, jasmineOpts }: RunFilesConfig,
  caps: readonly MatchCapabilities[]
): boolean {
  return Boolean(
    filtersByName({ mochaOpts, jasmineOpts }) ||
    specs.some(Array.isArray) ||
    caps.some(
      ({ alwaysMatch, ...cap }) =>
        'wdio:specs' in { ...cap, ...alwaysMatch } ||
        // Several browsers driven together, by their names.
        Object.values(cap).some((own) => Object(own).capabilities)
    )
  )
}

/** Gives each suite of a dashboard run a capability of its own, and so a worker, even beside another suite of its file. */
export function splitIntoGroups(
  caps: ExtendedCapabilities[],
  config: RunFilesConfig = {}
): void {
  const sent = process.env[REUSE_ENV.GROUPS]
  if (!sent || !Array.isArray(caps)) {
    return
  }
  // shortcut: the groups travel in the environment, which Windows caps at 32 KB; pass a file if a run of hundreds of tests hits it.
  const { groups, others } = JSON.parse(sent) as RerunGroups
  if (others && picksItsOwn(config, caps)) {
    return
  }
  const withFiles = (
    cap: MatchCapabilities,
    files: Pick<WebdriverIO.Capabilities, 'wdio:specs' | 'wdio:exclude'>
  ) => ({
    ...cap,
    ...(cap.alwaysMatch
      ? { alwaysMatch: { ...cap.alwaysMatch, ...files } }
      : files)
  })
  const own = (cap: MatchCapabilities, group: RerunGroup) => ({
    ...withFiles(cap, { 'wdio:specs': [group.specFile] }),
    'wdio:devtoolsOptions': {
      ...cap['wdio:devtoolsOptions'],
      runnerOptions: group.options
    }
  })
  const split = groups.map(({ specFile }) => specFile)
  const rest = (cap: MatchCapabilities) => {
    const excluded = (cap.alwaysMatch ?? cap)['wdio:exclude'] ?? []
    return withFiles(cap, {
      'wdio:exclude': [...excluded, ...new Set(split)]
    })
  }
  // In place: the launcher goes on with the array it passed.
  caps.splice(
    0,
    caps.length,
    ...caps.flatMap((cap) => [
      ...groups.map((group) => own(cap, group)),
      ...(others ? [rest(cap)] : [])
    ])
  )
}

/** Lays the options that pick this worker's tests over its config, which the framework reads once the session has started. */
export function applyRunnerOptions(
  config: object,
  options: RerunGroup['options'] | undefined
): void {
  const target = config as Record<string, unknown>
  for (const [key, value] of Object.entries(options ?? {})) {
    target[key] = Array.isArray(value)
      ? value
      : { ...(target[key] as object), ...(value as object) }
  }
}
