// What ties a failed request or a page error to a failure. Without a tie it only happened nearby, and is listed below what the failed step itself says.

import { commonCommand } from './action-mapping.js'
import type { FailureScene } from './failure-clue-types.js'
import { hasLikeElement, snapshotPageUrl } from './failure-locators.js'
import {
  failureValues,
  isNewProblemText,
  isPlaceholder,
  isProblemText
} from './failure-values.js'
import { networkRequestWindow } from './network-window.js'
import { parseSnapshotLine } from './snapshot-format.js'
import type { CommandLog, NetworkRequest } from './types.js'

const MAX_MESSAGE_CHARS = 200
/** With no earlier look at the page, longer text is more likely its help than a message. */
const MAX_UNSEEN_MESSAGE_CHARS = 80
/** A page that loads this soon after a failed request most likely moved because of it. */
export const REDIRECT_WITHIN_MS = 1500

/** What a test does to a page it is on. */
const INTERACTION = /^(click|doubleClick|tap|submit|setValue|selectBy\w+|keys)$/
/** A click or a load: each one the test passed after a problem makes that problem less likely to be the cause. */
export const isPageChange = (command: CommandLog) =>
  /^(url|navigateTo|click|tap|submit|setValue|fill)$/i.test(
    commonCommand(command.command)
  )

export const MISSING =
  /element wasn't found|no such element|NoSuchElement|Unable to locate element|to be (present|visible) for|still not (displayed|existing)|timed out waiting for|timed out after [\d.]+ ?s waiting for (?:visibility|presence|element)|waiting for element to be located|waiting until element is visible|could not be located|error while locating the element|Received: "not (displayed|existing)"/i

export const startOf = (command: CommandLog) =>
  command.startTime ?? command.timestamp

export function pathOf(url: string): string {
  return URL.canParse(url) ? new URL(url).pathname : url
}

const linesOf = (snapshot = '') =>
  snapshot.split('\n').flatMap((line) => {
    const node = parseSnapshotLine(line)
    return node?.name ? [{ role: node.role, name: node.name }] : []
  })

/** What the page showed in place of its content when the test failed. */
export function loadingText({ failed }: FailureScene): string | undefined {
  return linesOf(failed.snapshotText).find(
    ({ name }) => /[a-z]/i.test(name) && isPlaceholder(name)
  )?.name
}

/** The page the failed row was on, as the test first saw it: a later look can already show the message. */
function pageBefore({ before, pageUrl }: FailureScene): string | undefined {
  const place = pageUrl && pathOf(pageUrl)
  return before.find(({ snapshotText }) => {
    const url = snapshotPageUrl(snapshotText)
    return url && pathOf(url) === place
  })?.snapshotText
}

export interface PageMessage {
  text: string
  /** `problem`: words that say something went wrong; `alert`: text in any words that the page announced. */
  kind: 'problem' | 'alert'
  /** An earlier look at the page did not show it. */
  isNew: boolean
}

/** What the app itself said by the time the test failed, unless it had said so all along. */
export function pageMessage(scene: FailureScene): PageMessage | undefined {
  const { actual } = failureValues(scene.failed)
  const earlier = pageBefore(scene)
  const known = new Set(linesOf(earlier).map(({ name }) => name))
  const received = typeof actual === 'string' ? actual : undefined
  const lines = [
    ...(received ? [{ role: '', name: received }] : []),
    ...linesOf(scene.failed.snapshotText)
  ].filter(({ name }) => !known.has(name) && name.length <= MAX_MESSAGE_CHARS)
  const problem = lines.find(({ name }) =>
    earlier
      ? isNewProblemText(name)
      : isProblemText(name) &&
        (name === received || name.length <= MAX_UNSEEN_MESSAGE_CHARS)
  )
  if (problem) {
    const { name } = problem
    return {
      text: name,
      kind: 'problem',
      isNew: earlier !== undefined || name === received
    }
  }
  const alert = earlier && lines.find(({ role }) => role === 'alert')
  return alert ? { text: alert.name, kind: 'alert', isNew: true } : undefined
}

/** The page has a like element, so the locator is what went wrong. */
function isRenamed({ failed, message }: FailureScene): boolean {
  return MISSING.test(message) && hasLikeElement(failed)
}

/** The page stopped short: empty, or still loading. */
function isUnfinished(scene: FailureScene): boolean {
  const { snapshotText } = scene.failed
  const { actual } = failureValues(scene.failed)
  return (
    (snapshotText !== undefined && !linesOf(snapshotText).length) ||
    loadingText(scene) !== undefined ||
    (typeof actual === 'string' && isPlaceholder(actual))
  )
}

/** Whether it came of the last thing the test did to this page. */
function followsLastStep(scene: FailureScene, at: number): boolean {
  const last = [...scene.before]
    .reverse()
    .find((command) => INTERACTION.test(commonCommand(command.command)))
  return (
    last !== undefined &&
    startOf(last) >= (scene.pageSince ?? 0) &&
    at >= startOf(last)
  )
}

export function isErrorTied(scene: FailureScene, at: number): boolean {
  return (
    !isRenamed(scene) && (followsLastStep(scene, at) || isUnfinished(scene))
  )
}

/** An answer still on its way explains what is not there yet, not text the page already showed. */
export function isPendingTied(scene: FailureScene, start: number): boolean {
  return (
    !isRenamed(scene) &&
    (MISSING.test(scene.message) ||
      followsLastStep(scene, start) ||
      isUnfinished(scene))
  )
}

/** The check read text the page did show: a server failure elsewhere on the page does not explain which text that was. */
function readOtherText({ failed, message }: FailureScene): boolean {
  const { actual } = failureValues(failed)
  return (
    typeof actual === 'string' && actual.trim() !== '' && !MISSING.test(message)
  )
}

/** `moved`: the page went elsewhere right after. */
export function isRequestTied(
  scene: FailureScene,
  request: NetworkRequest,
  type: string,
  moved: boolean
): boolean {
  const { status = 0, method = 'GET' } = request
  const { start } = networkRequestWindow(request)
  const isThePage =
    type === 'document' &&
    (!scene.pageUrl || pathOf(scene.pageUrl) === pathOf(request.url))
  if (isThePage || moved) {
    return true
  }
  return (
    !isRenamed(scene) &&
    (((status >= 500 || !status) && !readOtherText(scene)) ||
      type === 'script' ||
      !/^(GET|HEAD)$/i.test(method) ||
      followsLastStep(scene, start) ||
      isUnfinished(scene) ||
      pageMessage(scene)?.kind === 'problem')
  )
}
