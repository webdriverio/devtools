import type { ExtendedCapabilities } from './types.js'
import type { SessionRecorder } from './session-recorder.js'
import type { SessionCapturer } from './session.js'

export type MultiremoteCapabilities = Record<
  string,
  { capabilities: ExtendedCapabilities }
>

/** Where a session's frames go: a multiremote instance names itself and, after the first, sends through the first's socket. */
export interface SessionIdentity {
  instanceName?: string
  upstream?: SessionCapturer
}

/** WDIO's runner test: every entry is an instance's `{capabilities}`. */
export function isMultiremoteCapabilities(
  caps: unknown
): caps is MultiremoteCapabilities {
  if (typeof caps !== 'object' || caps === null || Array.isArray(caps)) {
    return false
  }
  const entries = Object.values(caps)
  return (
    entries.length > 0 &&
    entries.every(
      (entry) =>
        typeof entry === 'object' && entry !== null && 'capabilities' in entry
    )
  )
}

/** The W3C capability objects of launcher caps: an array of them, a multiremote object, or an array of multiremote objects. */
export function w3cCapabilities(caps: unknown): ExtendedCapabilities[] {
  const instanceCaps = (mr: MultiremoteCapabilities) =>
    Object.values(mr).map((entry) => entry.capabilities)
  if (isMultiremoteCapabilities(caps)) {
    return instanceCaps(caps)
  }
  if (!Array.isArray(caps)) {
    return []
  }
  return caps.flatMap((cap: unknown) =>
    isMultiremoteCapabilities(cap)
      ? instanceCaps(cap)
      : [cap as ExtendedCapabilities]
  )
}

export function isMultiremoteBrowser(
  browser: WebdriverIO.Browser | WebdriverIO.MultiRemoteBrowser
): browser is WebdriverIO.MultiRemoteBrowser {
  return (browser as { isMultiRemote?: boolean }).isMultiRemote === true
}

/** Sends one instance's command and reload hooks to its own recorder, so every command lands on the session that ran it. */
export function routeInstanceHooks(
  instance: WebdriverIO.Browser,
  recorder: SessionRecorder
) {
  // New arrays: the instances share one hook array, so editing it in place would route every instance here.
  // The shared hooks (the user's, other services') stay; the service's own return early on a multiremote run.
  const beforeCommand = (command: string, args: string[]): Promise<void> =>
    recorder.beforeCommand(command, args, beforeCommand)
  instance.options.beforeCommand = [
    ...hookList(instance.options.beforeCommand),
    beforeCommand
  ]
  instance.options.afterCommand = [
    ...hookList(instance.options.afterCommand),
    (command: string, args: unknown[], result: unknown, error?: Error) =>
      recorder.afterCommand(
        command as Parameters<SessionRecorder['afterCommand']>[0],
        args,
        result,
        error
      )
  ]
  instance.options.onReload = [
    ...hookList(instance.options.onReload),
    (oldSessionId: string) => recorder.onReload(oldSessionId)
  ]
}

/** WDIO accepts a hook option as one function or an array of them. */
function hookList<T>(hooks: T | T[] | undefined): T[] {
  if (hooks === undefined) {
    return []
  }
  return Array.isArray(hooks) ? hooks : [hooks]
}
