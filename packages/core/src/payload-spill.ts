/**
 * Moves a session trace's large captured strings to disk while the run goes on.
 *
 * With `traceGranularity: 'session'` nothing is written until the session
 * ends, so every screenshot, filmstrip frame and response body stayed in
 * memory for the whole run, and a long one ran out of it. Once a second this
 * writes each such string to a file named by its content and turns the field
 * into a getter that reads the file back. Every reader, the exporter included,
 * still sees the same string, so the written trace does not change; only the
 * copy held in memory goes.
 *
 * A field is spilled only while it holds a data property: one already turned
 * into a getter is skipped, and a value assigned to it later goes through the
 * setter, which spills it too. A copy made by spreading a spilled object holds
 * the strings again and is spilled on the next pass, to the same file.
 *
 * A file lives while a field holds it: overwriting the field, or the run
 * dropping the object, deletes it. The folder goes when the process exits, and
 * a later run removes one whose process died first. The files are encrypted
 * with a key only this process holds: they are captures before redaction, and a
 * killed process leaves them behind.
 *
 * No failure of the disk reaches the run: what cannot be written stays in
 * memory, and what cannot be deleted is left.
 */

/// <reference lib="es2021.weakref" />

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes
} from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  capturesTrace,
  type DevToolsMode,
  type TraceGranularity
} from '@wdio/devtools-shared'
import type { TraceExportContext } from './trace-finalizer.js'

/** A file per value shorter than this would cost more than the string it frees. */
export const MIN_SPILL_LENGTH = 1024
const SPILL_INTERVAL_MS = 1000
const CIPHER = 'aes-256-gcm'
const IV_BYTES = 12
const TAG_BYTES = 16

/** One list of captured objects, and the string fields on them worth spilling. */
export interface SpillTarget {
  items: readonly object[] | undefined
  fields: readonly string[]
}

/** Every list a session trace is written from that holds large strings. */
export function spillTargets(ctx: TraceExportContext): SpillTarget[] {
  const frames = ['data']
  return [
    {
      items: ctx.actionSnapshots,
      fields: ['screenshot', 'snapshotText', 'pageSource']
    },
    { items: ctx.screencastFrames, fields: frames },
    { items: ctx.accumulatedFrames, fields: frames },
    {
      items: ctx.capturer.networkRequests,
      fields: ['requestBody', 'responseBody']
    },
    { items: ctx.capturer.commandsLog, fields: ['screenshot', 'result'] }
  ]
}

/** A UTF-8 file round-trips only a well-formed string; a lone surrogate stays in memory. */
function spillable(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= MIN_SPILL_LENGTH &&
    // Node 22+ has it; the ES2020 lib this repo compiles against does not.
    (value as unknown as { isWellFormed(): boolean }).isWellFormed()
  )
}

/** Spill folders are named by the machine and the process that own them, so a later run can remove one left by a process that died. The machine is named because containers can share a temp folder while their processes are invisible to each other. */
const spillDirPrefix = (): string =>
  `wdio-devtools-spill-${createHash('sha1').update(os.hostname()).digest('hex').slice(0, 8)}-`

/** Deletes a file or folder where the disk lets it: on Windows another program can hold one open. */
function removeQuietly(target: string): void {
  try {
    fs.rmSync(target, { recursive: true, force: true })
  } catch {
    // Left for a later run's sweep.
  }
}

/** Whether the folder is this user's own: another user's cannot be removed, and could be swapped for a link while it is. */
function ownFolder(dir: string): boolean {
  try {
    const { uid } = fs.lstatSync(dir)
    return process.getuid === undefined || uid === process.getuid()
  } catch {
    return false
  }
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    // EPERM: alive, but another user's.
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * Removes the spill folders of processes that are gone. The `exit` handler
 * misses a process killed by a signal or by running out of memory, the very
 * failure the spill is there to prevent.
 */
export function sweepStaleSpills(root = os.tmpdir()): void {
  let names: string[]
  try {
    names = fs.readdirSync(root)
  } catch {
    return
  }
  const prefix = spillDirPrefix()
  for (const name of names.filter((entry) => entry.startsWith(prefix))) {
    const pid = Number.parseInt(name.slice(prefix.length), 10)
    const dir = path.join(root, name)
    if (pid && pid !== process.pid && !processAlive(pid) && ownFolder(dir)) {
      removeQuietly(dir)
    }
  }
}

export interface PayloadSpillOptions {
  /** The adapter's export context: the same lists the trace is written from. */
  context: () => TraceExportContext | undefined
  /** Defaults to a new folder under the OS temp dir. */
  dir?: string
  log?: (level: 'warn' | 'info', message: string) => void
}

/** Where one spilled field's value lives: a file, or in memory when it is too short to spill. */
interface SpillCell {
  file?: string
  value?: unknown
}

export class PayloadSpill {
  readonly dir: string
  #context: () => TraceExportContext | undefined
  #log: PayloadSpillOptions['log']
  /** How many fields hold each file; a file no field holds is deleted. */
  #holders = new Map<string, number>()
  // A capture the run dropped, such as a frame the recorder's cap evicted, frees its file too.
  #collected = new FinalizationRegistry<SpillCell>((cell) =>
    this.#release(cell.file)
  )
  #timer: ReturnType<typeof setInterval> | undefined
  #stopped = false
  #readFailed = false
  #removeOnExit = () => this.#removeDir()
  #key = randomBytes(32)

  constructor(options: PayloadSpillOptions) {
    this.#context = options.context
    this.#log = options.log
    if (!options.dir) {
      sweepStaleSpills()
    }
    this.dir =
      options.dir ??
      fs.mkdtempSync(
        path.join(os.tmpdir(), `${spillDirPrefix()}${process.pid}-`)
      )
    process.once('exit', this.#removeOnExit)
  }

  start(): this {
    this.#timer ??= setInterval(() => this.spillNow(), SPILL_INTERVAL_MS)
    // The spill must never be what keeps a finished run's process alive.
    this.#timer.unref()
    return this
  }

  /** Spills whatever the lists gained since the last pass. */
  spillNow(): void {
    const ctx = this.#stopped ? undefined : this.#context()
    if (!ctx) {
      return
    }
    for (const { items, fields } of spillTargets(ctx)) {
      for (const item of items ?? []) {
        for (const field of fields) {
          this.#spillField(item, field)
        }
      }
    }
  }

  /**
   * Stops spilling and deletes every file. Only once nothing reads the captures
   * any more: a spilled field read after it is `undefined`. Selenium calls it
   * when its one session trace is written, since under Jest a test file never
   * sees its process exit. The others leave the folder to the process's exit,
   * because a trace can still be written after a session ends (a standalone
   * WebdriverIO run writes one per `deleteSession` and keeps capturing).
   */
  dispose(): void {
    this.#stop()
    process.removeListener('exit', this.#removeOnExit)
    this.#holders.clear()
    this.#removeDir()
  }

  #spillField(item: object, field: string): void {
    const own = Object.getOwnPropertyDescriptor(item, field)
    if (!own || !('value' in own) || !own.configurable || !own.writable) {
      return
    }
    if (!spillable(own.value)) {
      return
    }
    const cell: SpillCell = { file: this.#retain(own.value) }
    if (cell.file === undefined) {
      return
    }
    this.#collected.register(item, cell)
    Object.defineProperty(item, field, {
      enumerable: own.enumerable,
      configurable: true,
      get: () => (cell.file === undefined ? cell.value : this.#read(cell.file)),
      set: (next: unknown) => {
        const previous = cell.file
        cell.file = spillable(next) ? this.#retain(next) : undefined
        cell.value = cell.file === undefined ? next : undefined
        this.#release(previous)
      }
    })
  }

  /** The file holding `value`, written on first use; undefined once writing has failed. */
  #retain(value: string): string | undefined {
    if (this.#stopped) {
      return undefined
    }
    const file = path.join(
      this.dir,
      createHmac('sha256', this.#key).update(value, 'utf8').digest('hex')
    )
    const holders = this.#holders.get(file) ?? 0
    if (holders === 0) {
      try {
        fs.writeFileSync(file, this.#encrypted(value), { mode: 0o600 })
      } catch (err) {
        // A full or unwritable disk keeps the rest of the run in memory, as before the spill.
        this.#log?.('warn', `Stopped moving captures to disk: ${String(err)}`)
        this.#stop()
        return undefined
      }
    }
    this.#holders.set(file, holders + 1)
    return file
  }

  #encrypted(value: string): Buffer {
    const iv = randomBytes(IV_BYTES)
    const cipher = createCipheriv(CIPHER, this.#key, iv)
    return Buffer.concat([
      iv,
      cipher.update(value, 'utf8'),
      cipher.final(),
      cipher.getAuthTag()
    ])
  }

  /** Throws on a file that is not as it was written. */
  #decrypted(file: Buffer): string {
    const decipher = createDecipheriv(
      CIPHER,
      this.#key,
      file.subarray(0, IV_BYTES)
    )
    decipher.setAuthTag(file.subarray(-TAG_BYTES))
    return Buffer.concat([
      decipher.update(file.subarray(IV_BYTES, -TAG_BYTES)),
      decipher.final()
    ]).toString('utf8')
  }

  #release(file: string | undefined): void {
    const holders = file === undefined ? 0 : (this.#holders.get(file) ?? 0)
    if (holders > 1) {
      this.#holders.set(file!, holders - 1)
    } else if (holders === 1) {
      this.#holders.delete(file!)
      removeQuietly(file!)
    }
  }

  #read(file: string): string | undefined {
    try {
      return this.#decrypted(fs.readFileSync(file))
    } catch (err) {
      if (!this.#readFailed) {
        this.#readFailed = true
        this.#log?.(
          'warn',
          `A capture moved to disk cannot be read: ${String(err)}`
        )
      }
      return undefined
    }
  }

  #stop(): void {
    this.#stopped = true
    clearInterval(this.#timer)
    this.#timer = undefined
  }

  #removeDir(): void {
    removeQuietly(this.dir)
  }
}

export interface StartPayloadSpillOptions extends PayloadSpillOptions {
  mode?: DevToolsMode
  granularity?: TraceGranularity
}

/**
 * Starts a spill for a session trace, the only granularity that holds the whole
 * run: per-test and per-spec traces free each slice once it is written. Without
 * a usable temp folder the captures stay in memory, as in those.
 */
export function startPayloadSpill(
  options: StartPayloadSpillOptions
): PayloadSpill | undefined {
  if (
    !capturesTrace(options.mode) ||
    (options.granularity ?? 'session') !== 'session'
  ) {
    return undefined
  }
  try {
    return new PayloadSpill(options).start()
  } catch (err) {
    options.log?.('warn', `Keeping captures in memory: ${String(err)}`)
    return undefined
  }
}
