import {
  FAILURE_CLUE,
  type FailureClue,
  type FailureScene
} from './failure-clue-types.js'
import { pageMessage, pathOf } from './failure-clue-links.js'
import {
  BYSTANDER,
  oneLine,
  requestName,
  seconds
} from './failure-clue-rules.js'
import { likeness } from './failure-locators.js'
import {
  failedLocator,
  failureValues,
  isPlaceholder,
  isProblemText,
  type FailureValues
} from './failure-values.js'
import { isFailedRequest } from './network-status.js'
import { networkRequestWindow } from './network-window.js'
import type { NetworkRequest } from './types.js'

/** Two values this alike are one message mistyped, not the app reporting another. */
const SAME_MESSAGE = 0.7
/** An assertion that ended sooner read the value once rather than waiting for it. */
const ONE_READ_MS = 200
const MAX_BODY_CHARS = 500_000
const MAX_WALK_NODES = 20_000
const MIN_TEXT_CHARS = 3
/** One entry is too common a length to mean anything. */
const MIN_ENTRIES = 2

function shown(value: unknown): string {
  return typeof value === 'string'
    ? `"${oneLine(value, 80)}"`
    : oneLine(JSON.stringify(value) ?? String(value), 80)
}

function parsedBody(request: NetworkRequest): unknown {
  const body = request.responseBody
  if (!body || body.length > MAX_BODY_CHARS || !/^\s*[[{]/.test(body)) {
    return undefined
  }
  try {
    return JSON.parse(body)
  } catch {
    return undefined
  }
}

interface Leaf {
  key: string
  value: unknown
}

/** Every value in a parsed body with the key it sits under, breadth first and bounded, since a trace is untrusted. */
function valuesIn(body: unknown): Leaf[] {
  const queue: Leaf[] = [{ key: '', value: body }]
  for (let at = 0; at < queue.length && queue.length < MAX_WALK_NODES; at++) {
    const { key, value } = queue[at]
    if (value && typeof value === 'object') {
      for (const [name, child] of Object.entries(value)) {
        queue.push({ key: Array.isArray(value) ? key : name, value: child })
      }
    }
  }
  return queue
}

interface Received {
  request: NetworkRequest
  leaf: Leaf
}

function findReceived(
  scene: FailureScene,
  matches: (leaf: Leaf) => boolean
): Received | undefined {
  for (const request of [...scene.requests].reverse()) {
    // One that answered after the failure cannot be what the test should have seen.
    const arrived = networkRequestWindow(request).end <= scene.failedAt
    if (!arrived || isFailedRequest(request)) {
      continue
    }
    const leaf = valuesIn(parsedBody(request)).find(matches)
    if (leaf) {
      return { request, leaf }
    }
  }
  return undefined
}

/** `3` and `"3 orders"` both expect three; a number inside other text is no count. */
function expectedCount(expected: unknown): number | undefined {
  const [, digits] = /^(\d+)( \w+)?$/.exec(String(expected ?? '')) ?? []
  return digits === undefined ? undefined : Number(digits)
}

/** A list of records is what a page renders as rows; a list of names or ids can have any length. */
const holdsRecords = (value: unknown): boolean =>
  Array.isArray(value) &&
  value.every((entry) => entry !== null && typeof entry === 'object')

/** Names any response can have, which tie it to nothing. */
const GENERIC_WORDS =
  /^(api|item|data|list|result|value|json|http|www|com|app|get|all|expected|element|test|page|row|equal|length|size|count)$/

/** The words of an address, a selector or a message, without case and plural. */
const wordsOf = (text: string): Set<string> =>
  new Set(
    (
      text
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .toLowerCase()
        .match(/[a-z]{3,}/g) ?? []
    )
      .map((word) => word.replace(/ies$/, 'y').replace(/s$/, ''))
      .filter((word) => !GENERIC_WORDS.test(word))
  )

/** Whether the check, or the read just before it, names what the response is about; an equal count alone is chance. */
function namesTheSame(
  scene: FailureScene,
  { request, leaf }: Received
): boolean {
  const { failed, before } = scene
  const checked = wordsOf(
    [failed.error?.message, failed.args, before[before.length - 1]?.args]
      .map((part) => (typeof part === 'string' ? part : JSON.stringify(part)))
      .join(' ')
  )
  return [...wordsOf(`${pathOf(request.url)} ${leaf.key}`)].some((word) =>
    checked.has(word)
  )
}

function dataNotShown(
  scene: FailureScene,
  { expected, actual }: FailureValues,
  stillLoading: boolean
): FailureClue[] {
  const count = expectedCount(expected)
  const entries =
    count !== undefined && count >= MIN_ENTRIES
      ? findReceived(
          scene,
          ({ value }) => Array.isArray(value) && value.length === count
        )
      : undefined
  const shownAsSent =
    typeof actual === 'string' && serverSource(scene, actual) !== undefined
  const text =
    typeof expected === 'string' &&
    expected.length >= MIN_TEXT_CHARS &&
    !shownAsSent
      ? findReceived(scene, ({ value }) => value === expected)
      : undefined
  const found = entries ?? text
  if (!found) {
    return []
  }
  const key = found.leaf.key ? ` in "${oneLine(found.leaf.key, 40)}"` : ''
  const what = entries ? `${count} entries${key}` : `${shown(expected)}${key}`
  const instead =
    typeof actual === 'number' ||
    (typeof actual === 'string' && !/error|not found/i.test(actual))
      ? `but the page showed ${shown(actual)}`
      : 'but the page did not show them'
  return [
    {
      kind: FAILURE_CLUE.DATA_NOT_SHOWN,
      weight: !entries
        ? 74
        : !namesTheSame(scene, entries)
          ? BYSTANDER
          : holdsRecords(entries.leaf.value)
            ? 74
            : 60,
      headline: `${requestName(found.request, scene.siteUrl)} returned ${what}, ${instead}`,
      detail: stillLoading
        ? 'The data had arrived, but the page had not rendered it yet.'
        : 'The data arrived, so look at how the page reads and renders this response.',
      requestId: found.request.id
    }
  ]
}

function readTooEarly(scene: FailureScene, actual: unknown): FailureClue[] {
  if (typeof actual !== 'string' || !isPlaceholder(actual)) {
    return []
  }
  const { failed } = scene
  const took = failed.timestamp - (failed.startTime ?? failed.timestamp)
  const once = took < ONE_READ_MS
  return [
    {
      kind: FAILURE_CLUE.READ_TOO_EARLY,
      weight: once ? 78 : 60,
      headline: once
        ? `The test read ${shown(actual)} once, before the page had finished loading`
        : `The page still said ${shown(actual)} after ${seconds(took)}`,
      ...(once
        ? { advice: 'Wait for the expected value instead of reading it once.' }
        : {})
    }
  ]
}

/** How two texts differ when a reader would not see it at a glance. */
function subtleDifference(expected: string, actual: string): string {
  const squeeze = (text: string) => text.replace(/\s+/g, ' ').trim()
  if (squeeze(expected) === squeeze(actual)) {
    return 'They differ only in whitespace.'
  }
  return squeeze(expected).toLowerCase() === squeeze(actual).toLowerCase()
    ? 'They differ only in letter case.'
    : ''
}

function serverSource(
  scene: FailureScene,
  actual: string
): Received | undefined {
  // A message of the app's own can hold any word a response does.
  if (isProblemText(actual)) {
    return undefined
  }
  return findReceived(
    scene,
    ({ value }) =>
      typeof value === 'string' &&
      value.length >= MIN_TEXT_CHARS &&
      actual.includes(value)
  )
}

const ELEMENT_COUNT = /ElementsArrayOfSize$|elementsCount$/

function countDiffers(
  { failed }: FailureScene,
  expected: number,
  actual: number
): FailureClue {
  const locator = failedLocator(failed)
  const elements = actual === 1 ? 'element' : 'elements'
  return {
    kind: FAILURE_CLUE.VALUE_DIFFERS,
    weight: 50,
    headline:
      locator && ELEMENT_COUNT.test(failed.command)
        ? `${oneLine(locator, 80)} matched ${actual} ${elements} where the test expected ${expected}`
        : `The test got ${actual} where it expected ${expected}`
  }
}

function pathAndQuery(url: string): string {
  if (!URL.canParse(url)) {
    return url
  }
  const { pathname, search, hash } = new URL(url)
  return `${pathname}${search}${hash}`
}

function valueDiffers(
  scene: FailureScene,
  expected: unknown,
  actual: unknown
): FailureClue[] {
  if (typeof actual === 'number' && typeof expected === 'number') {
    return [countDiffers(scene, expected, actual)]
  }
  if (
    typeof actual !== 'string' ||
    typeof expected !== 'string' ||
    !actual ||
    actual === `not ${expected}`
  ) {
    return []
  }
  if (URL.canParse(actual) && /^(https?:|\/)/.test(expected)) {
    const place =
      [pathOf, pathAndQuery].find((of) => of(actual) !== of(expected)) ?? String
    return [
      {
        kind: FAILURE_CLUE.VALUE_DIFFERS,
        weight: 50,
        headline: `The page was at ${place(actual)}, not ${place(expected)}`
      }
    ]
  }
  const sent = serverSource(scene, actual)
  const detail =
    subtleDifference(expected, actual) ||
    (sent
      ? `That matches what the server sent: ${sent.leaf.key || 'a value'} is ${shown(sent.leaf.value)} in ${requestName(sent.request, scene.siteUrl)}. Check the expected value and the test data.`
      : '')
  return [
    {
      kind: FAILURE_CLUE.VALUE_DIFFERS,
      weight: 50,
      headline: `The test got ${shown(actual)} where it expected ${shown(expected)}`,
      ...(detail ? { detail } : {}),
      ...(sent ? { requestId: sent.request.id } : {})
    }
  ]
}

/** The sign that closes a message, which reads as part of its text. */
const CLOSE_SIGN = /\s*[×✕✖✗⨯]\s*$/

/** A message in which the app itself says something went wrong, unless the test expected one. */
export function pageMessageClues(scene: FailureScene): FailureClue[] {
  const { expected, actual } = failureValues(scene.failed)
  if (
    scene.expectsProblem ||
    likeness(String(expected ?? ''), String(actual ?? '')) >= SAME_MESSAGE
  ) {
    return []
  }
  const said = pageMessage(scene)
  if (!said) {
    return []
  }
  const text = said.text.replace(CLOSE_SIGN, '')
  if (said.kind === 'alert') {
    return [
      {
        kind: FAILURE_CLUE.PAGE_MESSAGE,
        weight: 49,
        headline: `The page showed the alert ${shown(text)}`
      }
    ]
  }
  return [
    {
      kind: FAILURE_CLUE.PAGE_MESSAGE,
      // With no earlier look at the page, the text may be part of it.
      weight: said.isNew ? 75 : 65,
      headline: `The page said ${shown(text)}`,
      detail:
        'The app reported a problem, so check what the test did before this step.'
    }
  ]
}

/** What the two values of a failed assertion say, read against what the server sent. */
export function valueClues(scene: FailureScene): FailureClue[] {
  const { expected, actual } = failureValues(scene.failed)
  if (expected === undefined && actual === undefined) {
    return []
  }
  const early = readTooEarly(scene, actual)
  return [
    ...early,
    ...dataNotShown(scene, { expected, actual }, early.length > 0),
    ...(early.length ? [] : valueDiffers(scene, expected, actual))
  ]
}
