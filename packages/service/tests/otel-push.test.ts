import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { ARTIFACTS_MANIFEST_VERSION } from '@wdio/devtools-shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  pushRunManifests,
  type PushRunManifestsInput
} from '../src/otel-push.js'

const RUN_ID = 'run-1'
const STARTED_AT_MS = 1_000
const MANIFEST = 'devtools-artifacts-session-1.json'

type Otel = {
  loadManifests: ReturnType<typeof vi.fn>
  pushManifests: ReturnType<typeof vi.fn>
}

const entry = (file: string, runId = RUN_ID, mtimeMs = STARTED_AT_MS + 1) => ({
  file,
  manifest: { runId },
  mtimeMs
})

const makeLog = () => ({
  info: vi.fn<(message: string) => void>(),
  warn: vi.fn<(message: string) => void>()
})

async function closedPort(): Promise<number> {
  const server = net.createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as net.AddressInfo
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

describe('pushRunManifests', () => {
  let dir: string
  let log: ReturnType<typeof makeLog>
  let otel: Otel

  const run = (overrides: Partial<PushRunManifestsInput> = {}) =>
    pushRunManifests({
      dir,
      runId: RUN_ID,
      startedAtMs: STARTED_AT_MS,
      options: {},
      load: () => Promise.resolve(otel),
      log,
      ...overrides
    })

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'otel-push-'))
    await fs.writeFile(path.join(dir, MANIFEST), '{}')
    await fs.writeFile(path.join(dir, 'trace-1.zip'), '')
    log = makeLog()
    otel = {
      loadManifests: vi.fn((files: string[]) => ({
        loaded: files.map((file) => entry(file)),
        problems: [],
        skipped: []
      })),
      pushManifests: vi.fn(async () => ({
        summary: 'pushed 1 test',
        unreadable: []
      }))
    }
  })

  afterEach(async () => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    await fs.rm(dir, { recursive: true, force: true })
  })

  it('returns without loading when the run wrote no manifests', async () => {
    await fs.rm(path.join(dir, MANIFEST))
    const load = vi.fn(() => Promise.resolve(otel))

    await run({ load })

    expect(load).not.toHaveBeenCalled()
    expect(log.info).toHaveBeenCalledOnce()
    expect(log.warn).not.toHaveBeenCalled()
  })

  it('warns with the install command when @wdio/opentelemetry is missing', async () => {
    const missing = Object.assign(
      new Error(
        "Cannot find package '@wdio/opentelemetry' imported from /app/wdio.conf.ts"
      ),
      { code: 'ERR_MODULE_NOT_FOUND' }
    )

    await run({ load: () => Promise.reject(missing) })

    expect(log.warn).toHaveBeenCalledWith(
      'otel is set but @wdio/opentelemetry is not installed: npm i -D @wdio/opentelemetry'
    )
    expect(otel.pushManifests).not.toHaveBeenCalled()
  })

  it('warns with the install command when the CJS loader cannot find @wdio/opentelemetry', async () => {
    const missing = Object.assign(
      new Error("Cannot find module '@wdio/opentelemetry'"),
      {
        code: 'MODULE_NOT_FOUND'
      }
    )

    await run({ load: () => Promise.reject(missing) })

    expect(log.warn).toHaveBeenCalledWith(
      'otel is set but @wdio/opentelemetry is not installed: npm i -D @wdio/opentelemetry'
    )
    expect(otel.pushManifests).not.toHaveBeenCalled()
  })

  it('reports a missing dependency of @wdio/opentelemetry as a failed push, not as a missing package', async () => {
    const missing = Object.assign(
      new Error(
        "Cannot find package 'fflate' imported from /app/node_modules/@wdio/opentelemetry/dist/index.js"
      ),
      { code: 'ERR_MODULE_NOT_FOUND' }
    )

    await run({ load: () => Promise.reject(missing) })

    expect(log.warn).toHaveBeenCalledWith(
      `OpenTelemetry push failed: ${missing.message}`
    )
    expect(otel.pushManifests).not.toHaveBeenCalled()
  })

  it('warns and does not push when loading fails for another reason', async () => {
    await run({ load: () => Promise.reject(new Error('boom')) })

    expect(log.warn).toHaveBeenCalledWith('OpenTelemetry push failed: boom')
    expect(otel.pushManifests).not.toHaveBeenCalled()
  })

  it('pushes only manifests of this run', async () => {
    otel.loadManifests.mockReturnValue({
      loaded: [entry('foreign', 'run-other')],
      problems: [],
      skipped: []
    })

    await run()

    expect(otel.pushManifests).not.toHaveBeenCalled()
    expect(log.info).toHaveBeenLastCalledWith(
      'OpenTelemetry: no manifests belong to this run, nothing to push'
    )
  })

  it('pushes only manifests written at or after the run started', async () => {
    await fs.utimes(path.join(dir, MANIFEST), new Date(0), new Date(0))

    await run()

    expect(otel.loadManifests).not.toHaveBeenCalled()
    expect(otel.pushManifests).not.toHaveBeenCalled()
  })

  it('drops a manifest that vanishes before it is stat-ed', async () => {
    const gone = path.join(dir, 'devtools-artifacts-gone.json')
    await fs.writeFile(gone, '{}')
    const realStat = fs.stat
    const stat = vi.spyOn(fs, 'stat').mockImplementation(async (file) => {
      if (file === gone) {
        throw Object.assign(new Error('gone'), { code: 'ENOENT' })
      }
      return realStat(file)
    })

    await run()
    stat.mockRestore()

    expect(otel.loadManifests).toHaveBeenCalledWith([path.join(dir, MANIFEST)])
    expect(log.warn).not.toHaveBeenCalled()
  })

  it('neither parses nor warns about an unreadable manifest written before the run started', async () => {
    const old = path.join(dir, 'devtools-artifacts-old.json')
    await fs.writeFile(old, 'not json')
    await fs.utimes(old, new Date(0), new Date(0))

    await run()

    expect(otel.loadManifests).toHaveBeenCalledWith([path.join(dir, MANIFEST)])
    expect(log.warn).not.toHaveBeenCalled()
  })

  it('warns each loader problem and still pushes the loaded manifests', async () => {
    const good = entry(path.join(dir, MANIFEST))
    otel.loadManifests.mockReturnValue({
      loaded: [good],
      problems: ['bad manifest: unexpected token'],
      skipped: []
    })

    await run()

    expect(log.warn).toHaveBeenCalledWith('bad manifest: unexpected token')
    expect(otel.pushManifests).toHaveBeenCalledWith(
      expect.objectContaining({ manifests: [good] })
    )
  })

  it('warns each manifest skipped as newer and still pushes the loaded ones', async () => {
    const good = entry(path.join(dir, MANIFEST))
    const newer =
      'newer.json: manifest version 3 was written by a newer devtools than this reader supports (max 2); upgrade @wdio/opentelemetry or the tool reading it'
    otel.loadManifests.mockReturnValue({
      loaded: [good],
      problems: [],
      skipped: [newer]
    })

    await run()

    expect(log.warn).toHaveBeenCalledWith(newer)
    expect(otel.pushManifests).toHaveBeenCalledWith(
      expect.objectContaining({ manifests: [good] })
    )
  })

  it('warns once that nothing was pushed when every manifest is newer', async () => {
    const newer =
      'newer.json: manifest version 3 was written by a newer devtools than this reader supports (max 2); upgrade @wdio/opentelemetry or the tool reading it'
    otel.loadManifests.mockReturnValue({
      loaded: [],
      problems: [],
      skipped: [newer]
    })

    await run()

    expect(log.warn).toHaveBeenCalledWith(
      'nothing pushed; 1 manifest(s) are newer than this @wdio/opentelemetry'
    )
    expect(log.info).not.toHaveBeenCalled()
    expect(otel.pushManifests).not.toHaveBeenCalled()
  })

  it('warns when the push rejects', async () => {
    otel.pushManifests.mockRejectedValue(new Error('collector down'))

    await run()

    expect(log.warn).toHaveBeenCalledWith(
      'OpenTelemetry push failed: collector down'
    )
  })

  it('warns and gives up when the push outlasts the timeout', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    otel.pushManifests.mockReturnValue(new Promise(() => {}))

    const pending = run()
    while (otel.pushManifests.mock.calls.length === 0) {
      await new Promise((resolve) => setImmediate(resolve))
    }
    await vi.advanceTimersByTimeAsync(30_000)
    await pending

    expect(log.warn).toHaveBeenCalledWith(
      'OpenTelemetry push timed out after 30000 ms; it may be partial or incomplete'
    )
  })

  it('waits for pushTimeoutMs instead of the default', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    otel.pushManifests.mockReturnValue(new Promise(() => {}))

    const pending = run({ options: { pushTimeoutMs: 5_000 } })
    while (otel.pushManifests.mock.calls.length === 0) {
      await new Promise((resolve) => setImmediate(resolve))
    }
    await vi.advanceTimersByTimeAsync(4_999)
    expect(log.warn).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await pending

    expect(log.warn).toHaveBeenCalledWith(
      'OpenTelemetry push timed out after 5000 ms; it may be partial or incomplete'
    )
  })

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 31])(
    'falls back to the default timeout for pushTimeoutMs %s',
    async (pushTimeoutMs) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      otel.pushManifests.mockReturnValue(new Promise(() => {}))

      const pending = run({ options: { pushTimeoutMs } })
      while (otel.pushManifests.mock.calls.length === 0) {
        await new Promise((resolve) => setImmediate(resolve))
      }
      await vi.advanceTimersByTimeAsync(30_000)
      await pending

      expect(log.warn).toHaveBeenCalledWith(
        `OpenTelemetry pushTimeoutMs ${pushTimeoutMs} is invalid; using 30000 ms`
      )
      expect(log.warn).toHaveBeenCalledWith(
        'OpenTelemetry push timed out after 30000 ms; it may be partial or incomplete'
      )
    }
  )

  it('warns with the unreadable zips when the push reports failure', async () => {
    otel.pushManifests.mockResolvedValue({
      summary: 'pushed 0 tests',
      unreadable: ['trace-1.zip']
    })

    await run()

    expect(log.info).toHaveBeenCalledWith('pushed 0 tests')
    expect(log.warn).toHaveBeenCalledWith(
      'OpenTelemetry push incomplete; unreadable zips: trace-1.zip'
    )
  })

  it('passes the endpoint options through and logs the summary on success', async () => {
    await run({
      options: { artifactBaseUrl: 'https://ci.example/run', traceZips: true }
    })

    expect(otel.pushManifests).toHaveBeenCalledWith(
      expect.objectContaining({
        artifactBaseUrl: 'https://ci.example/run',
        traceZips: true,
        warn: log.warn
      })
    )
    expect(log.info).toHaveBeenLastCalledWith('pushed 1 test')
    expect(log.warn).not.toHaveBeenCalled()
  })

  it('pushes a real manifest through @wdio/opentelemetry and warns when the endpoint is down', async () => {
    vi.stubEnv(
      'OTEL_EXPORTER_OTLP_ENDPOINT',
      `http://127.0.0.1:${await closedPort()}`
    )
    vi.stubEnv('OTEL_EXPORTER_OTLP_TIMEOUT', '1000')
    await fs.writeFile(
      path.join(dir, MANIFEST),
      JSON.stringify({
        manifestVersion: ARTIFACTS_MANIFEST_VERSION,
        sessionId: 'session-1',
        runId: RUN_ID,
        artifacts: [],
        tests: [
          {
            uid: 'uid-1',
            title: 'logs in',
            specFile: 'login.spec.ts',
            state: 'pass',
            attempt: 0,
            startTime: 1_000_000,
            endTime: 1_000_500,
            durationMs: 500
          }
        ]
      })
    )

    await expect(
      run({ load: () => import('../../otel/src/index.ts') })
    ).resolves.toBeUndefined()

    expect(log.warn).toHaveBeenCalledWith(
      expect.stringMatching(
        /^OpenTelemetry push failed: export failed: 0 span\(s\) reached the collector.*ECONNREFUSED/
      )
    )
  })
})
