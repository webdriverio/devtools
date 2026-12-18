import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { liveDashboards } from '../src/mcp/discovery.js'

let dir: string

function plant(port: number, record: object): string {
  const file = path.join(dir, `${port}.json`)
  fs.writeFileSync(file, JSON.stringify(record))
  return file
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-dashboards-'))
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('liveDashboards', () => {
  it('lists running dashboards latest first, on whatever port they took', () => {
    plant(3000, {
      url: 'http://localhost:3000',
      pid: process.pid,
      startedAt: 1,
      cwd: '/a'
    })
    plant(3002, {
      url: 'http://127.0.0.1:3002',
      pid: process.pid,
      startedAt: 2,
      cwd: '/b'
    })
    expect(liveDashboards(dir).map((d) => d.url)).toEqual([
      'http://127.0.0.1:3002',
      'http://localhost:3000'
    ])
  })

  it('removes a record whose backend has died, and one pointing off this machine', () => {
    const dead = plant(3001, {
      url: 'http://localhost:3001',
      pid: 2 ** 22 + 1,
      startedAt: 3,
      cwd: '/c'
    })
    const remote = plant(3003, {
      url: 'http://10.0.0.5:3003',
      pid: process.pid,
      startedAt: 4,
      cwd: '/d'
    })
    expect(liveDashboards(dir)).toEqual([])
    expect(fs.existsSync(dead)).toBe(false)
    expect(fs.existsSync(remote)).toBe(false)
  })

  it('finds none when no dashboard ever ran', () => {
    expect(liveDashboards(path.join(dir, 'missing'))).toEqual([])
  })
})
