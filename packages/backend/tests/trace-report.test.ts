import { randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  TRACE_REPORT_PATH,
  TRACE_REPORT_SLOT,
  TRACE_REPORT_TEMPLATE
} from '@wdio/devtools-shared'

import { runShowTraceCli } from '../src/show-trace.js'
import { writeTraceReport } from '../src/trace-report.js'
import * as utils from '../src/utils.js'

vi.mock('../src/utils.js', () => ({
  getDevtoolsApp: vi.fn(),
  getCollectorSource: vi.fn()
}))

let root: string
/** Longer than one read of a file stream, so a chunk boundary falls inside it. */
const zip = randomBytes(200_001)

const traceBodies = (page: string) =>
  [
    ...page.matchAll(
      new RegExp(`${TRACE_REPORT_PATH}="([^"]*)">([^<]*)</script>`, 'g')
    )
  ].map(([, name, body]) => ({ name, bytes: Buffer.from(body, 'base64') }))

async function write(relative: string, body: string | Buffer) {
  const file = path.join(root, relative)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, body)
  return file
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'trace-report-'))
  vi.mocked(utils.getDevtoolsApp).mockResolvedValue(path.join(root, 'app'))
  await write(
    `app/${TRACE_REPORT_TEMPLATE}`,
    `<body>${TRACE_REPORT_SLOT}<script>player</script></body>`
  )
})

afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(root, { recursive: true, force: true })
})

describe('writeTraceReport', () => {
  it('writes every trace whole, under an escaped name, and creates the folder', async () => {
    const file = await write('one.zip', zip)
    const report = path.join(root, 'new/folder/report.html')

    const size = await writeTraceReport(
      [
        { file, path: 'run/one.zip' },
        { file, path: 'a "b" & <c>.zip' }
      ],
      report
    )

    const page = await fs.readFile(report, 'utf8')
    expect(size).toBe(Buffer.byteLength(page))
    expect(page).not.toContain(TRACE_REPORT_SLOT)
    expect(page).toContain('<script>player</script></body>')
    const [first, second] = traceBodies(page)
    expect(first.name).toBe('run/one.zip')
    expect(first.bytes.equals(zip)).toBe(true)
    expect(second.name).toBe('a &quot;b&quot; &amp; <c>.zip')
    expect(second.bytes.equals(zip)).toBe(true)
  })

  it('keeps an earlier report when a trace cannot be read', async () => {
    const report = await write('report.html', 'earlier')

    await expect(
      writeTraceReport(
        [{ file: path.join(root, 'gone.zip'), path: 'gone.zip' }],
        report
      )
    ).rejects.toThrow('ENOENT')

    expect(await fs.readFile(report, 'utf8')).toBe('earlier')
    expect(await fs.readdir(root)).toEqual(['app', 'report.html'])
  })

  it('says what is missing when the installed app holds no template', async () => {
    await fs.rm(path.join(root, 'app'), { recursive: true })

    await expect(
      writeTraceReport([], path.join(root, 'report.html'))
    ).rejects.toThrow('No report template')
  })
})

describe('show-trace --html', () => {
  it('writes over no trace when it is given one as the report', async () => {
    const first = await write('a.zip', zip)
    const second = await write('b.zip', zip)
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit ${code}`)
    })

    await expect(runShowTraceCli(['--html', first, second])).rejects.toThrow(
      'exit 1'
    )

    expect(said.mock.calls.join()).toContain('--html <file>')
    expect((await fs.readFile(first)).equals(zip)).toBe(true)
  })

  it('names the traces from the folder they share, not from this machine', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await write('run/login/trace.zip', zip)
    await write('run/logout/trace.zip', zip)
    const report = path.join(root, 'report.html')

    await runShowTraceCli([path.join(root, 'run'), '--html', report])

    const page = await fs.readFile(report, 'utf8')
    expect(traceBodies(page).map(({ name }) => name)).toEqual([
      'login/trace.zip',
      'logout/trace.zip'
    ])
    expect(page).not.toContain(root)
  })
})
