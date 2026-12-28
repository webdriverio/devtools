import {
  nearestFrame,
  type CommandLog,
  type TracePlayerFrame
} from '@wdio/devtools-shared'

import type { PlayerArchive } from '../../controller/context.js'

/** A picture of the page: a live row's own, or a trace's frame by its entry in the zip. */
export type Picture = { base64: string } | { entry: string }

/** What the page looked like after a command: in a live run its own screenshot, in a trace the frame stamped for it. */
export function pictureOf(
  { callId, screenshot, timestamp }: CommandLog,
  frames: readonly TracePlayerFrame[] = [],
  shots?: Record<string, { entry?: string }>
): Picture | undefined {
  if (screenshot) {
    return { base64: screenshot }
  }
  // Stamped a little after its action returns, where the frame before it still shows the page before.
  const entry =
    (callId && shots?.[callId]?.entry) || nearestFrame(frames, timestamp)?.entry
  return entry ? { entry } : undefined
}

/** Twice as wide as the one over the bar, for a sharp screen. */
const WIDTH = 416
/** Two are on screen at most; the others are those the pointer went over. */
const MAX_KEPT = 100

const keyOf = (picture: Picture): string =>
  'entry' in picture ? picture.entry : picture.base64

function bytesOf(base64: string): Blob {
  const binary = atob(base64.replace(/^data:[^,]*,/, ''))
  const bytes = new Uint8Array(binary.length)
  for (let at = 0; at < bytes.length; at++) {
    bytes[at] = binary.charCodeAt(at)
  }
  return new Blob([bytes])
}

async function scaled(blob: Blob): Promise<string> {
  const source = await createImageBitmap(blob, { resizeWidth: WIDTH })
  const canvas = new OffscreenCanvas(source.width, source.height)
  canvas.getContext('2d')?.drawImage(source, 0, 0)
  source.close()
  return URL.createObjectURL(
    await canvas.convertToBlob({ type: 'image/webp', quality: 0.86 })
  )
}

/** Small copies of the run's screenshots, made as they are first shown. */
export class Pictures {
  readonly #onLoad: () => void
  #archive?: PlayerArchive
  /** In order of use, so the oldest is dropped first; none while it is made, or for one that cannot be. */
  #kept = new Map<string, string | undefined>()

  constructor(onLoad: () => void) {
    this.#onLoad = onLoad
  }

  /** The picture's copy once made; undefined, and the making started, until then. */
  get(picture: Picture | undefined): string | undefined {
    if (!picture) {
      return undefined
    }
    const key = keyOf(picture)
    if (!this.#kept.has(key)) {
      void this.#make(key, picture)
      return undefined
    }
    const url = this.#kept.get(key)
    this.#kept.delete(key)
    this.#kept.set(key, url)
    return url
  }

  /** Reads from this trace from now on. */
  use(archive: PlayerArchive | undefined): void {
    if (archive !== this.#archive) {
      this.clear()
      this.#archive = archive
    }
  }

  clear(): void {
    this.#kept.forEach(drop)
    this.#kept = new Map()
  }

  async #make(key: string, picture: Picture): Promise<void> {
    // What is still being made when all are cleared then belongs to no one.
    const kept = this.#kept
    kept.set(key, undefined)
    for (const [oldest, url] of kept) {
      if (kept.size <= MAX_KEPT) {
        break
      }
      drop(url)
      kept.delete(oldest)
    }
    try {
      const blob =
        'entry' in picture
          ? await this.#archive?.entries.read(picture.entry)
          : bytesOf(picture.base64)
      const url = blob && (await scaled(blob))
      if (kept === this.#kept && kept.has(key)) {
        kept.set(key, url)
        this.#onLoad()
      } else {
        drop(url)
      }
    } catch {
      // An image the browser cannot decode leaves its place empty.
    }
  }
}

function drop(url: string | undefined): void {
  if (url) {
    URL.revokeObjectURL(url)
  }
}
