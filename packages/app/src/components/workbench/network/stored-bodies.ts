import type { NetworkRequest } from '@wdio/devtools-shared'

import type { PlayerArchive } from '../../../controller/context.js'

/** Response bodies a player trace stores beside its HAR, read from the zip when their request is opened; the host re-renders as each lands. */
export class StoredResponseBodies {
  readonly #onLoad: () => void
  #archive?: PlayerArchive
  #bodies = new Map<string, string>()
  #requested = new Set<string>()
  #reading = new Set<string>()

  constructor(onLoad: () => void) {
    this.#onLoad = onLoad
  }

  /** `request` with its stored body once read; as it is, with a read started, until then. */
  withBody(
    request: NetworkRequest,
    archive: PlayerArchive | undefined
  ): NetworkRequest {
    if (archive !== this.#archive) {
      this.#archive = archive
      this.#bodies = new Map()
      this.#requested = new Set()
      this.#reading = new Set()
    }
    const entry = archive?.responseBodies[request.id]
    if (!archive || !entry || request.responseBody !== undefined) {
      return request
    }
    const body = this.#bodies.get(entry)
    if (body !== undefined) {
      return { ...request, responseBody: body }
    }
    if (!this.#requested.has(entry)) {
      this.#requested.add(entry)
      const bodies = this.#bodies
      this.#reading.add(entry)
      void archive.entries.text(entry).then((text) => {
        if (bodies !== this.#bodies) {
          return
        }
        if (text !== undefined) {
          bodies.set(entry, text)
        }
        this.#reading.delete(entry)
        this.#onLoad()
      })
    }
    return request
  }

  /** Whether `request`'s stored body is still being read. */
  reading(request: NetworkRequest): boolean {
    const entry = this.#archive?.responseBodies[request.id]
    return entry !== undefined && this.#reading.has(entry)
  }

  /** `requests` with every stored body, for a file that must hold them all. */
  async withBodies(
    requests: readonly NetworkRequest[],
    archive: PlayerArchive | undefined
  ): Promise<NetworkRequest[]> {
    const whole: NetworkRequest[] = []
    for (const request of requests) {
      const entry = archive?.responseBodies[request.id]
      const responseBody =
        request.responseBody ??
        (archive && entry ? await archive.entries.text(entry) : undefined)
      whole.push(
        responseBody === undefined ? request : { ...request, responseBody }
      )
    }
    return whole
  }
}
