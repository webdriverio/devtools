import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import logger from '@wdio/logger'
import type { FileSavedWsPayload } from '@wdio/devtools-shared'

const log = logger('@wdio/devtools-backend')

/** A save as it is seen here, before it gets its number. */
export type SavedFile = Omit<FileSavedWsPayload, 'save'>

/** One save can reach the watcher as several events: a rename, a write, a change of attributes. */
const SETTLE_MS = 100

/**
 * Announces saves in the folders a run's sources came from: the spec, and the
 * page objects and helpers beside the files it recorded. A file counts when it
 * has an extension the run's sources have, so a trace or log written there does not.
 */
export class SaveWatcher {
  #folders = new Map<string, fs.FSWatcher>()
  /** Resolved path to the spelling the run recorded, which is what the dashboard knows it by. */
  #recorded = new Map<string, string>()
  #extensions = new Set<string>()
  #settling = new Map<string, NodeJS.Timeout>()
  #lastSaved = new Map<string, number>()
  #startedAt = Date.now()
  #onSave: (save: SavedFile) => void

  constructor(onSave: (save: SavedFile) => void) {
    this.#onSave = onSave
  }

  watch(sources: Iterable<string>, baseDir: string): void {
    for (const source of sources) {
      try {
        this.#watchSource(source, baseDir)
      } catch (error) {
        // A path from another machine or a bundler: the other sources are still watched.
        log.debug(`Cannot watch ${source}: ${(error as Error).message}`)
      }
    }
  }

  #watchSource(source: string, baseDir: string): void {
    const file = source.startsWith('file://')
      ? fileURLToPath(source)
      : path.resolve(baseDir, source)
    const stat = fs.statSync(file, { throwIfNoEntry: false })
    if (this.#recorded.has(file) || !stat?.isFile()) {
      return
    }
    this.#recorded.set(file, source)
    this.#lastSaved.set(file, stat.mtimeMs)
    this.#extensions.add(path.extname(file))
    this.#watchFolder(path.dirname(file))
  }

  stop(): void {
    this.#folders.forEach((watcher) => watcher.close())
    this.#settling.forEach((timer) => clearTimeout(timer))
    this.#folders.clear()
    this.#settling.clear()
    this.#recorded.clear()
  }

  // The folder, not the file: an editor that saves by renaming would leave a file's own watcher on the old one.
  #watchFolder(folder: string): void {
    if (this.#folders.has(folder)) {
      return
    }
    try {
      const watcher = fs.watch(folder, (_event, name) => {
        if (name && this.#extensions.has(path.extname(name))) {
          this.#settle(path.join(folder, name))
        }
      })
      watcher.on('error', (error) => log.warn(`${folder}: ${error.message}`))
      this.#folders.set(folder, watcher)
    } catch (error) {
      log.warn(`Cannot watch ${folder}: ${(error as Error).message}`)
    }
  }

  #settle(file: string): void {
    clearTimeout(this.#settling.get(file))
    this.#settling.set(
      file,
      setTimeout(() => {
        this.#settling.delete(file)
        this.#announce(file)
      }, SETTLE_MS)
    )
  }

  // macOS also reports changes from just before the watch began, and a change of attributes is not a save.
  #announce(file: string): void {
    const savedAt = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs
    if (
      savedAt === undefined ||
      savedAt <= (this.#lastSaved.get(file) ?? this.#startedAt)
    ) {
      return
    }
    this.#lastSaved.set(file, savedAt)
    const recorded = this.#recorded.get(file)
    this.#onSave({ file: recorded ?? file, recorded: recorded !== undefined })
  }
}
