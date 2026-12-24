import type { ReactiveController, ReactiveControllerHost } from 'lit'

import { TRACE_OPEN_EVENT, TRACE_OPEN_PHASE_LABEL } from './constants.js'
import { downloadTrace, traceUrlFrom } from './trace-download.js'
import type { ButtonProgress } from '../components/progress-button.js'
import type {
  TraceOpenPhase,
  TraceOpenProgress
} from './trace-parse-protocol.js'
import { traceParamFrom } from '../utils/trace-link.js'
import { sourcesFromDrop, type TraceSource } from '../utils/trace-sources.js'

type Host = ReactiveControllerHost & HTMLElement

/** What the app does with what was opened: one zip into the player, several into a list. */
export interface TraceOpenTargets {
  /** Calls `onRead` once the trace is read, before it is shown, so nothing reads the address in between. */
  one: (
    bytes: Blob,
    onPhase: TraceOpenProgress,
    onRead: () => void
  ) => Promise<void>
  many: (sources: readonly TraceSource[]) => void
}

const fileName = (path: string): string => path.split('/').pop() || path

/** The hosted player's open flow: files or folders picked in the UI or dropped anywhere, or a zip `?trace=` names. */
export class TraceOpenController implements ReactiveController {
  opening = false
  phase?: TraceOpenPhase
  /** How far through the phase the open is, from 0 to 1, where that can be known. */
  share?: number
  /** What is opening came with the address, so nothing on this page was asked for it. */
  linked = false
  error?: string

  readonly #host: Host
  readonly #targets: TraceOpenTargets
  readonly #onUserOpen: () => void

  /** `onUserOpen` runs as the viewer opens a trace by hand, never for the one `?trace=` names. */
  constructor(
    host: Host,
    targets: TraceOpenTargets,
    onUserOpen: () => void = () => {}
  ) {
    this.#host = host
    this.#targets = targets
    this.#onUserOpen = onUserOpen
    host.addController(this)
  }

  /** What the open is doing, for the button that started it. */
  get progress(): ButtonProgress | undefined {
    if (!this.opening) {
      return undefined
    }
    const { phase = 'reading', share } = this
    return {
      label: TRACE_OPEN_PHASE_LABEL[phase],
      share,
      done: phase === 'opened'
    }
  }

  hostConnected() {
    this.#host.addEventListener(TRACE_OPEN_EVENT, this.#onAnnounced)
    window.addEventListener('dragover', this.#onDragOver)
    window.addEventListener('drop', this.#onDrop)
    const linked = traceParamFrom(window.location.search)
    if (linked !== null) {
      void this.openUrl(linked)
    }
  }

  hostDisconnected() {
    this.#host.removeEventListener(TRACE_OPEN_EVENT, this.#onAnnounced)
    window.removeEventListener('dragover', this.#onDragOver)
    window.removeEventListener('drop', this.#onDrop)
  }

  async open(sources: readonly TraceSource[]) {
    if (this.opening) {
      return
    }
    if (!sources.length) {
      this.error = 'No trace .zip found in what was opened'
      this.#host.requestUpdate()
      return
    }
    this.error = undefined
    if (sources.length > 1) {
      this.#targets.many(sources)
      this.#onUserOpen()
      this.#host.requestUpdate()
      return
    }
    await this.#openOne(sources[0], this.#onUserOpen)
  }

  /** Downloads and opens the zip at `raw`, resolved against `page`; only https or `page`'s own origin is fetched. */
  async openUrl(raw: string, page = new URL(window.location.href)) {
    if (this.opening) {
      return
    }
    let url: URL
    try {
      if (!raw.trim()) {
        throw new Error('The trace parameter is empty')
      }
      url = traceUrlFrom(raw, page)
    } catch (error) {
      this.error = `Could not open the trace URL: ${(error as Error).message}`
      this.#host.requestUpdate()
      return
    }
    this.error = undefined
    this.linked = true
    // Named by host and path alone: a signed URL's query is a credential, not a name.
    await this.#openOne({
      path: `${url.host}${url.pathname}`,
      read: () => {
        this.#onPhase('downloading')
        return downloadTrace(url, {
          page,
          onShare: (share) => this.#onPhase('downloading', share)
        })
      }
    })
  }

  dismissError() {
    this.error = undefined
    this.#host.requestUpdate()
  }

  async #openOne(source: TraceSource, onRead = () => {}) {
    this.opening = true
    this.#host.requestUpdate()
    try {
      await this.#targets.one(await source.read(), this.#onPhase, () => {
        this.#onPhase('opened', 1)
        onRead()
      })
    } catch (error) {
      this.error = `Could not open ${fileName(source.path)}: ${(error as Error).message}`
    } finally {
      this.opening = false
      this.linked = false
      this.phase = this.share = undefined
      this.#host.requestUpdate()
    }
  }

  #onPhase = (phase: TraceOpenPhase, share?: number): void => {
    this.phase = phase
    this.share = share
    this.#host.requestUpdate()
  }

  #onAnnounced = (event: CustomEvent<readonly TraceSource[]>): void => {
    void this.open(event.detail)
  }

  // Unhandled, a drop outside the landing screen navigates the tab to the zip.
  #onDragOver = (event: DragEvent): void => {
    event.preventDefault()
  }

  #onDrop = (event: DragEvent): void => {
    event.preventDefault()
    void this.openDrop(sourcesFromDrop(event.dataTransfer))
  }

  /** Opens what a drop held, once its folders have been walked. */
  async openDrop(collected: Promise<TraceSource[]>) {
    let sources: TraceSource[]
    try {
      sources = await collected
    } catch (error) {
      this.error = `Could not read what was dropped: ${(error as Error).message}`
      this.#host.requestUpdate()
      return
    }
    await this.open(sources)
  }
}
