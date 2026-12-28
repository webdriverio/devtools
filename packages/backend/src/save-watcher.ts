import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import logger from '@wdio/logger'
import type { FileSavedWsPayload } from '@wdio/devtools-shared'

const log = logger('@wdio/devtools-backend')

/** A save as it is seen here, before it gets its number. */
export interface SavedFile extends Omit<
  FileSavedWsPayload,
  'save' | 'renamed'
> {
  /** What a file of the run held until this save, and what it holds now. */
  before?: string
  after?: string
}

/** One save can reach the watcher as several events: a rename, a write, a change of attributes. */
const SETTLE_MS = 100

/** Tells two states of a file apart when a save falls in the same tick of the clock as the one before, as one by renaming can. */
const versionOf = ({ mtimeMs, ino, size }: fs.Stats): string =>
  [mtimeMs, ino, size].join()

/**
 * Announces saves in the folders a run's sources came from: the spec, and the
 * page objects and helpers beside the files it recorded. A file counts when it
 * has an extension the run's sources have, so a trace or log written there does not.
 */
export class SaveWatcher {
  #folders = new Map<string, fs.FSWatcher>()
  /** By resolved path: the spelling the run recorded, which is what the dashboard knows it by, and the text it ran. */
  #recorded = new Map<string, { source: string; text: string }>()
  #extensions = new Set<string>()
  #settling = new Map<string, NodeJS.Timeout>()
  #lastSaved = new Map<string, string>()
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
    if (this.#recorded.has(file)) {
      return
    }
    const stat = fs.statSync(file, { throwIfNoEntry: false })
    if (!stat?.isFile()) {
      return
    }
    this.#recorded.set(file, { source, text: fs.readFileSync(file, 'utf8') })
    this.#lastSaved.set(file, versionOf(stat))
    this.#extensions.add(path.extname(file))
    this.#watchFolder(path.dirname(file))
  }

  /** Forgets the run; the sources of the next one can be watched after it. */
  stop(): void {
    this.#folders.forEach((watcher) => watcher.close())
    this.#settling.forEach((timer) => clearTimeout(timer))
    this.#folders.clear()
    this.#settling.clear()
    this.#recorded.clear()
    this.#lastSaved.clear()
    this.#extensions.clear()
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
      this.#noteVersions(folder)
    } catch (error) {
      log.warn(`Cannot watch ${folder}: ${(error as Error).message}`)
    }
  }

  /** What each file is as the watch begins. The clock cannot tell: on Linux a new file's own time can lie a few milliseconds back. */
  #noteVersions(folder: string): void {
    for (const name of fs.readdirSync(folder)) {
      const file = path.join(folder, name)
      const stat = fs.statSync(file, { throwIfNoEntry: false })
      if (stat?.isFile() && !this.#lastSaved.has(file)) {
        this.#lastSaved.set(file, versionOf(stat))
      }
    }
  }

  #settle(file: string): void {
    clearTimeout(this.#settling.get(file))
    this.#settling.set(
      file,
      setTimeout(() => {
        this.#settling.delete(file)
        try {
          this.#announce(file)
        } catch (error) {
          // Gone or locked by its editor a moment later, and nothing else catches an error thrown here.
          log.warn(`Cannot read ${file}: ${(error as Error).message}`)
        }
      }, SETTLE_MS)
    )
  }

  // macOS also reports changes from just before the watch began, and a change of attributes is not a save.
  #announce(file: string): void {
    const stat = fs.statSync(file, { throwIfNoEntry: false })
    if (!stat?.isFile() || versionOf(stat) === this.#lastSaved.get(file)) {
      return
    }
    this.#lastSaved.set(file, versionOf(stat))
    const known = this.#recorded.get(file)
    if (!known) {
      this.#onSave({ file, recorded: false })
      return
    }
    const { source, text: before } = known
    known.text = fs.readFileSync(file, 'utf8')
    this.#onSave({ file: source, recorded: true, before, after: known.text })
  }
}
