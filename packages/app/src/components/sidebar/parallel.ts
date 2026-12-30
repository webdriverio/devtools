import {
  DEFAULT_PARALLEL,
  type Metadata,
  type RunnerOptions
} from '@wdio/devtools-shared'

import { RUN_PARALLEL_KEY } from '../../controller/constants.js'

/** How many suites the run's config lets the dashboard run at once; a phone runs one, unless it says otherwise. */
export function parallelLimit(metadata: Metadata | undefined): number {
  const asked = (metadata?.options as RunnerOptions | undefined)?.parallel
  return asked ?? (metadata?.device ? 1 : DEFAULT_PARALLEL)
}

export const isParallelOn = (): boolean =>
  localStorage.getItem(RUN_PARALLEL_KEY) !== 'false'

export const setParallelOn = (on: boolean): void =>
  localStorage.setItem(RUN_PARALLEL_KEY, String(on))

/** How many suites the next run takes at once: the limit, or one after the other with the switch off. */
export const suitesAtOnce = (metadata: Metadata | undefined): number =>
  isParallelOn() ? parallelLimit(metadata) : 1
