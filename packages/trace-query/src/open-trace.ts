import fs from 'node:fs/promises'
import type { TracePlayerData } from '@wdio/devtools-shared'
import {
  bytesZipSource,
  openTraceArchive,
  readTracePayload,
  type TraceArchive,
  type ZipSource
} from '@wdio/devtools-trace/trace-reader'
import {
  DEFAULT_MAX_INFLATED_BYTES,
  DEFAULT_MAX_ZIP_BYTES,
  URL_SCHEME
} from './constants.js'
import { describeUrl, downloadTrace, httpsGet } from './download.js'
import { checkedFile, fileZipSource } from './file-source.js'
import { guardedRealPath } from './local-paths.js'
import { traceInFolder } from './output-folder.js'
import { checkedRedactPatterns } from './redact-patterns.js'
import { traceRedactor, type TraceRedactor } from './redaction.js'
import type {
  HttpGet,
  OpenedTrace,
  OpenTraceOptions,
  TraceHandle,
  TraceSelection,
  TraceTarget
} from './types.js'

/** What a query reads behind a handle: the parsed payload, the archive for entries read on demand, the test it was opened for, and the redactor unless redaction is off. */
export interface TraceState {
  data: TracePlayerData
  archive: TraceArchive
  test?: TraceSelection
  redactor?: TraceRedactor
}

type ReadOptions = Pick<
  OpenTraceOptions,
  'maxInflatedBytes' | 'redact' | 'redactPatterns'
>

// The payload's shape follows shared, so it stays behind the handle rather than on the published API.
const states = new WeakMap<TraceHandle, TraceState>()

/** A manifest's test as a trace shows it: the run wrote its title, so it is redacted like the trace. */
export function redactedTest(
  test: TraceSelection,
  redactor: TraceRedactor | undefined
): TraceSelection {
  return redactor ? { ...test, title: redactor.text(test.title) } : test
}

async function handleFor(
  source: ZipSource,
  options: ReadOptions,
  test?: TraceSelection
): Promise<TraceHandle> {
  const archive = await openTraceArchive(source)
  const data = await readTracePayload(
    archive,
    options.maxInflatedBytes ?? DEFAULT_MAX_INFLATED_BYTES
  )
  const handle = Object.freeze({}) as TraceHandle
  const redactor =
    options.redact === false
      ? undefined
      : traceRedactor(data.trace, options.redactPatterns)
  // The manifest the title came from was written by the run, so it is redacted like the trace.
  const shownTest = test && redactedTest(test, redactor)
  states.set(handle, {
    data,
    archive,
    ...(shownTest ? { test: shownTest } : {}),
    ...(redactor ? { redactor } : {})
  })
  return handle
}

/** Opens a trace zip from any byte source, reading only the entries the payload is built from. */
export async function openTraceSource(
  source: ZipSource,
  options: ReadOptions = {}
): Promise<TraceHandle> {
  const redactPatterns = checkedRedactPatterns(options.redactPatterns)
  return handleFor(source, { ...options, redactPatterns })
}

export function traceStateOf(handle: TraceHandle): TraceState {
  const state = states.get(handle)
  if (!state) {
    throw new Error('Not a trace handle: open the trace with openTraceSource')
  }
  return state
}

async function openLocal(
  location: string,
  options: OpenTraceOptions,
  target: TraceTarget | undefined
): Promise<OpenedTrace> {
  const roots = options.allowedRoots ?? []
  const real = await guardedRealPath(location, roots)
  const found = (await fs.stat(real)).isDirectory()
    ? await traceInFolder(real, target, roots)
    : { zipPath: real }
  const file = await checkedFile(found.zipPath, roots)
  const maxZipBytes = options.maxZipBytes ?? DEFAULT_MAX_ZIP_BYTES
  if (file.size > maxZipBytes) {
    throw new Error(
      `Cannot open ${file.path}: it is larger than the ${maxZipBytes}-byte limit`
    )
  }
  const handle = await handleFor(fileZipSource(file), options, found.test)
  const { test } = traceStateOf(handle)
  return {
    handle,
    source: file.path,
    ...(test ? { test } : {})
  }
}

async function openRemote(
  location: URL,
  options: OpenTraceOptions,
  get: HttpGet
): Promise<OpenedTrace> {
  const bytes = await downloadTrace(
    location,
    {
      allowedHosts: options.allowedHosts ?? [],
      allowPrivateNetwork: options.allowPrivateNetwork ?? false,
      maxZipBytes: options.maxZipBytes ?? DEFAULT_MAX_ZIP_BYTES
    },
    get
  )
  const handle = await handleFor(bytesZipSource(bytes), options)
  return { handle, source: describeUrl(location) }
}

/** `openTrace` with the https transport injected, so tests need no server. */
export async function openTraceWith(
  location: string,
  options: OpenTraceOptions,
  target: TraceTarget | undefined,
  get: HttpGet
): Promise<OpenedTrace> {
  const checked = {
    ...options,
    redactPatterns: checkedRedactPatterns(options.redactPatterns)
  }
  if (URL_SCHEME.test(location)) {
    return openRemote(new URL(location), checked, get)
  }
  return openLocal(location, checked, target)
}

/** Opens a trace from a local zip, a run's output folder (through its artifacts manifests), or an https URL such as a span's `devtools.artifact.url`. A target picks the test in a folder; a zip or URL opens whole. */
export function openTrace(
  location: string,
  options: OpenTraceOptions = {},
  target?: TraceTarget
): Promise<OpenedTrace> {
  return openTraceWith(
    location,
    options,
    target,
    httpsGet(options.allowPrivateNetwork ?? false)
  )
}
