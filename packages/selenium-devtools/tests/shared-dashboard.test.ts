import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  joinSharedDashboard,
  publishSharedDashboard,
  runDashboard,
  runnerPid
} from '../src/helpers/sharedDashboard.js'

describe('runnerPid', () => {
  it('is the runner of a worker thread, which shares its process', () => {
    expect(runnerPid({ CUCUMBER_WORKER_ID: '1' }, false)).toBe(process.pid)
  })

  it('is the parent of a worker process', () => {
    const { send } = process
    try {
      process.send = () => true
      expect(runnerPid({ MOCHA_WORKER_ID: '0' }, true)).toBe(process.ppid)
      // Jest names its one worker in band as well.
      process.send = undefined
      expect(runnerPid({ JEST_WORKER_ID: '1' }, true)).toBeUndefined()
    } finally {
      process.send = send
    }
  })

  it('is nothing outside a worker', () => {
    expect(runnerPid({}, false)).toBeUndefined()
  })
})

describe('a dashboard shared by the workers of one run', () => {
  let dir: string
  let server: http.Server
  let port: number
  const RUNNER = 4242
  const fileOf = (nth: number) => path.join(dir, `run-${RUNNER}-${nth}.json`)
  const join = (timeoutMs = 5000) =>
    joinSharedDashboard(RUNNER, 'localhost', timeoutMs, dir)

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-dashboard-'))
    server = http.createServer((_request, response) => response.end())
    await new Promise<void>((resolve) =>
      server.listen(0, 'localhost', () => resolve())
    )
    port = (server.address() as net.AddressInfo).port
  })

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve))
    fs.rmSync(dir, { recursive: true, force: true })
  })

  // Regression: workers that started together each opened a dashboard window.
  it('is started by one worker and joined by the others once it is up', async () => {
    const starts = await join()
    expect(starts).toEqual({ file: fileOf(0) })

    const others = [1, 2].map(() => join())
    const dashboard = { port, runId: 'run-1', profile: 'window' }
    publishSharedDashboard(fileOf(0), dashboard)
    expect(await Promise.all(others)).toEqual([{ dashboard }, { dashboard }])
  })

  // Regression: a worker removed the file of one that is gone just after another had claimed it, and both started one.
  it('is started again by one worker alone when the file names one that is gone', async () => {
    publishSharedDashboard(fileOf(0), { port, runId: 'old' })
    await new Promise((resolve) => server.close(resolve))
    server = http.createServer((_request, response) => response.end())
    const [first, ...rest] = [join(), join(), join()].map((joined) =>
      joined.then((result) => {
        if ('file' in result) {
          server.listen(port, 'localhost', () =>
            publishSharedDashboard(result.file, { port, runId: 'new' })
          )
        }
        return result
      })
    )
    const results = await Promise.all([first!, ...rest])
    expect(results.filter((result) => 'file' in result)).toEqual([
      { file: fileOf(1) }
    ])
  })

  // Regression: a worker that looked whether the port was free held it while it did, which another took for the dashboard.
  it('is not taken for running because something holds its port', async () => {
    await new Promise((resolve) => server.close(resolve))
    const holder = net.createServer((socket) => socket.destroy())
    await new Promise<void>((resolve) =>
      holder.listen(port, 'localhost', () => resolve())
    )
    publishSharedDashboard(fileOf(0), { port, runId: 'old' })
    try {
      expect(await join()).toEqual({ file: fileOf(1) })
    } finally {
      holder.close()
    }
  })

  it('is started by another worker when the first one never got it up', async () => {
    fs.writeFileSync(fileOf(0), '')
    expect(await join(150)).toEqual({ file: fileOf(1) })
  })

  // Regression: a folder that cannot be written to made the worker ask again without end.
  it('fails where no file can be written', async () => {
    fs.rmSync(dir, { recursive: true })
    await expect(join()).rejects.toThrow('ENOENT')
  })

  it.skipIf(!process.getuid)(
    'is not looked for in a folder other users can write to',
    async () => {
      vi.spyOn(os, 'tmpdir').mockReturnValue(dir)
      try {
        fs.mkdirSync(path.join(dir, `wdio-devtools-${process.getuid!()}`))
        fs.chmodSync(
          path.join(dir, `wdio-devtools-${process.getuid!()}`),
          0o777
        )
        await expect(
          joinSharedDashboard(RUNNER, 'localhost', 100)
        ).rejects.toThrow('not a folder of this user alone')
        expect(runDashboard(RUNNER)).toBeUndefined()
      } finally {
        vi.restoreAllMocks()
      }
    }
  )

  it('is found by the runner, whose worker started it', async () => {
    vi.spyOn(os, 'tmpdir').mockReturnValue(dir)
    try {
      const joined = await joinSharedDashboard(RUNNER, 'localhost', 100)
      expect(runDashboard(RUNNER)).toBeUndefined()
      const dashboard = { port, runId: 'run-1', profile: 'window' }
      publishSharedDashboard((joined as { file: string }).file, dashboard)
      expect(runDashboard(RUNNER)).toEqual(dashboard)
    } finally {
      vi.restoreAllMocks()
    }
  })
})
