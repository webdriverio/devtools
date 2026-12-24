import { randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import {
  TRACE_REPORT_PATH,
  TRACE_REPORT_SLOT,
  TRACE_REPORT_TEMPLATE,
  TRACE_REPORT_TYPE
} from '@wdio/devtools-shared'

import type { TraceRunFile } from './trace-files.js'
import { getDevtoolsApp } from './utils.js'

const attribute = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('"', '&quot;')

async function* reportParts(
  template: string,
  traces: readonly TraceRunFile[]
): AsyncGenerator<string> {
  const at = template.indexOf(TRACE_REPORT_SLOT)
  yield template.slice(0, at)
  for (const trace of traces) {
    yield `<script type="${TRACE_REPORT_TYPE}" ${TRACE_REPORT_PATH}="${attribute(trace.path)}">`
    yield* createReadStream(trace.file, { encoding: 'base64' })
    yield '</script>\n'
  }
  yield template.slice(at + TRACE_REPORT_SLOT.length)
}

async function reportTemplate(): Promise<string> {
  const file = path.join(await getDevtoolsApp(), TRACE_REPORT_TEMPLATE)
  const template = await fs.readFile(file, 'utf8').catch(() => '')
  if (!template.includes(TRACE_REPORT_SLOT)) {
    throw new Error(
      `No report template at ${file}. Update @wdio/devtools-app, or build it in a checkout.`
    )
  }
  return template
}

/** Writes the player and `traces` into one HTML file that opens without a server, and returns its size. A trace is streamed in, so the run's size does not decide the memory used. */
export async function writeTraceReport(
  traces: readonly TraceRunFile[],
  file: string
): Promise<number> {
  const template = await reportTemplate()
  const partial = `${file}.${randomUUID()}.partial`
  await fs.mkdir(path.dirname(path.resolve(file)), { recursive: true })
  try {
    await pipeline(reportParts(template, traces), createWriteStream(partial))
    await fs.rename(partial, file)
  } catch (error) {
    await fs.rm(partial, { force: true })
    throw error
  }
  return (await fs.stat(file)).size
}
