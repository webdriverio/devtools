import {
  captureCeilingsApply,
  isAppiumCapabilities
} from './capture-call-guard.js'
import { PageShots } from './page-shots.js'
import { bidiSender, seleniumBidi, type BidiSend } from './selenium-bidi.js'
import {
  SNAPSHOT_DRIVER_PROBE_TIMEOUT_MS,
  withTimeout
} from './with-timeout.js'

const DIALOG_OPENED = 'browsingContext.userPromptOpened'
const DIALOG_CLOSED = 'browsingContext.userPromptClosed'

/** The tabs with a dialog (alert, confirm, prompt) open. Such a page answers no screenshot until the dialog closes, and by then it is a later page. */
export class OpenDialogs {
  readonly #contexts = new Set<string>()
  readonly #onOpen = new Set<() => void>()

  get any(): boolean {
    return this.#contexts.size > 0
  }

  opened(context: string): void {
    this.#contexts.add(context)
    this.#onOpen.forEach((stop) => stop())
  }

  closed(context: string): void {
    this.#contexts.delete(context)
  }

  clear(): void {
    this.#contexts.clear()
  }

  /** `work`, or undefined as soon as a dialog opens. */
  unlessOpened<T>(work: Promise<T>): Promise<T | undefined> {
    return new Promise((resolve, reject) => {
      const stop = () => resolve(undefined)
      this.#onOpen.add(stop)
      void work
        .then(resolve, reject)
        .finally(() => void this.#onOpen.delete(stop))
    })
  }
}

export interface BidiShotSession {
  send: BidiSend
  dialogs: OpenDialogs
  /** The current window. A WebDriver call, so a dialog the last command opened is known once it answers. */
  context: () => Promise<string | null | undefined>
  /** Taken instead when the browser refuses a BiDi screenshot, and from then on when it leaves one unanswered. */
  classic?: () => Promise<string | null | undefined>
}

/** Screenshots over BiDi, which the driver takes while it runs other commands. */
export function bidiShots(session: BidiShotSession): PageShots {
  const { send, dialogs, context, classic } = session
  let unanswered = false
  const shoot = async (): Promise<string | undefined> => {
    const window = await context()
    if (!window || dialogs.any) {
      return undefined
    }
    // Timed alone: the driver may answer `context` only after a find that waits, which says nothing about BiDi.
    const reply = await withTimeout(
      send('browsingContext.captureScreenshot', { context: window }),
      SNAPSHOT_DRIVER_PROBE_TIMEOUT_MS,
      undefined,
      () => {
        unanswered = true
      }
    )
    return typeof reply?.data === 'string' ? reply.data : undefined
  }
  return new PageShots(async () => {
    if (unanswered && classic) {
      return (await classic()) ?? undefined
    }
    // Refused most often because the last command's page load replaced the page under it: once more shows the new one.
    return dialogs
      .unlessOpened(shoot())
      .catch(async () =>
        classic
          ? ((await classic()) ?? undefined)
          : dialogs.unlessOpened(shoot())
      )
  })
}

/** {@link bidiShots} on a selenium-webdriver driver; undefined where only the classic call works: no BiDi, an Appium session, or a Chrome that leaves BiDi calls to popups unanswered. Call it after the inspectors attach, as {@link seleniumBidiSend}. */
export async function seleniumShots(
  driver: unknown,
  capabilities: unknown,
  calls: Pick<BidiShotSession, 'context' | 'classic'>
): Promise<PageShots | undefined> {
  if (
    isAppiumCapabilities(capabilities) ||
    captureCeilingsApply(capabilities)
  ) {
    return undefined
  }
  try {
    const bidi = await seleniumBidi(driver)
    if (!bidi) {
      return undefined
    }
    const send = bidiSender(bidi)
    const dialogs = new OpenDialogs()
    bidi.socket.on('message', (raw) => noteDialog(dialogs, String(raw)))
    await send('session.subscribe', { events: [DIALOG_OPENED, DIALOG_CLOSED] })
    return bidiShots({ ...calls, send, dialogs })
  } catch {
    return undefined
  }
}

function noteDialog(dialogs: OpenDialogs, raw: string): void {
  // Every frame passes here, page bodies included, so only a dialog's is parsed.
  if (!raw.includes('browsingContext.userPrompt')) {
    return
  }
  try {
    const { method, params } = JSON.parse(raw) as {
      method?: string
      params?: { context?: string }
    }
    if (method === DIALOG_OPENED && params?.context) {
      dialogs.opened(params.context)
    } else if (method === DIALOG_CLOSED && params?.context) {
      dialogs.closed(params.context)
    }
  } catch {
    /* a frame that is not JSON is not an event */
  }
}
