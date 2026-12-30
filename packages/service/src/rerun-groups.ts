import { REUSE_ENV, type RerunGroup } from '@wdio/devtools-shared'

import type { ExtendedCapabilities } from './types.js'

type MatchCapabilities = ExtendedCapabilities & {
  alwaysMatch?: WebdriverIO.Capabilities
}

/** Gives each suite of a dashboard rerun a capability of its own, and so a worker, even beside another suite of its file. */
export function splitIntoGroups(caps: ExtendedCapabilities[]): void {
  const sent = process.env[REUSE_ENV.GROUPS]
  if (!sent || !Array.isArray(caps)) {
    return
  }
  // shortcut: the groups travel in the environment, which Windows caps at 32 KB; pass a file if a run of hundreds of tests hits it.
  const groups = JSON.parse(sent) as RerunGroup[]
  const own = (cap: MatchCapabilities, group: RerunGroup) => {
    const specs = { 'wdio:specs': [group.specFile] }
    return {
      ...cap,
      ...(cap.alwaysMatch
        ? { alwaysMatch: { ...cap.alwaysMatch, ...specs } }
        : specs),
      'wdio:devtoolsOptions': {
        ...cap['wdio:devtoolsOptions'],
        runnerOptions: group.options
      }
    }
  }
  // In place: the launcher goes on with the array it passed.
  caps.splice(
    0,
    caps.length,
    ...caps.flatMap((cap) => groups.map((group) => own(cap, group)))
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
