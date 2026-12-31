import { parse as shellParse } from 'shell-quote'
import { RERUN_SLOT, type RunnerRequestBody } from '@wdio/devtools-shared'

import { escapeFilterRegex, wholeTitle } from './framework-filters.js'

/** Cucumber's filter, the one runner whose template names its tests with `--name`. */
const NAME_SLOT = `--name "${RERUN_SLOT.testName}"`

const isString = (token: unknown): token is string => typeof token === 'string'

/** Cucumber's filter reads a scenario's own title, the others a test's with those of the suites around it. */
const nameOf = ({ entryType, fullTitle, label }: RunnerRequestBody): string =>
  (entryType === 'test' && fullTitle) || label || fullTitle || ''

/** The feature file an entry stands for as a whole: `--name` matches scenario titles, never a feature's. */
function wholeFeature(entry: RunnerRequestBody): string | undefined {
  const { entryType, suiteType, featureFile, specFile } = entry
  return entryType === 'suite' && suiteType === 'feature'
    ? featureFile || (specFile?.endsWith('.feature') ? specFile : undefined)
    : undefined
}

/** One pattern for all of these; several suites run beside each other, so there each title is matched whole. */
function patternOf(
  entries: readonly RunnerRequestBody[],
  isCucumber: boolean,
  beside: boolean
): string {
  return entries
    .map((entry) => {
      const name = escapeFilterRegex(nameOf(entry))
      if (!beside) {
        // A dash at its start would make it an option of the runner.
        return name.replace(/^-/, '\\-')
      }
      return isCucumber ? `^${name}$` : wholeTitle(name, entry)
    })
    .join('|')
}

/**
 * The command that reruns an entry, or the group a run of several gives this process, from the template its adapter
 * sent. The template is parsed before its slot is filled, so nothing in a title or an id is read as shell syntax.
 */
export function genericCommand(payload: RunnerRequestBody): string[] {
  const { rerunCommand: template, launchCommand, runAll, groups } = payload
  if (runAll && payload.parallel && payload.parallelCommand) {
    const parallel = String(payload.parallel)
    return shellParse(payload.parallelCommand)
      .filter(isString)
      .map((token) => token.replace(RERUN_SLOT.parallel, parallel))
  }
  const entries = groups?.flat() ?? [payload]
  const usesTestId = Boolean(template?.includes(RERUN_SLOT.testId))
  const isTargeted =
    !runAll &&
    entries.every(
      (entry) =>
        ['test', 'suite'].includes(entry.entryType) &&
        (usesTestId ? entry.uid : nameOf(entry))
    )
  // A run with no usable selector relaunches everything.
  if (!template || !isTargeted) {
    return shellParse(launchCommand || template || '').filter(isString)
  }
  const isCucumber = template.includes(NAME_SLOT)
  const features = isCucumber ? entries.map(wholeFeature).filter(isString) : []
  if (features.length) {
    return [
      ...shellParse(template.replace(NAME_SLOT, '')).filter(isString),
      ...features
    ]
  }
  const [slot, values] = usesTestId
    ? [RERUN_SLOT.testId, entries.map(({ uid }) => uid)]
    : [RERUN_SLOT.testName, [patternOf(entries, isCucumber, Boolean(groups))]]
  return shellParse(template)
    .filter(isString)
    .flatMap((token) =>
      token.includes(slot)
        ? values.map((value) => token.split(slot).join(value))
        : [token]
    )
}
