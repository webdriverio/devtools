/**
 * Where the running dashboards are: each backend started with `mcp` leaves a
 * `<port>.json` (`LiveDashboardRecord`) under the user's home folder while it
 * runs, which `devtools-mcp` reads to reach whichever run is up, on whatever
 * port it took.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  LIVE_DASHBOARD_DIR,
  type LiveDashboardRecord
} from '@wdio/devtools-shared'

export function liveDashboardDir(home: string = os.homedir()): string {
  return path.join(home, ...LIVE_DASHBOARD_DIR)
}

function recordPath(dir: string, port: number): string {
  return path.join(dir, `${port}.json`)
}

/** Records this dashboard; returns the function that removes the record again. */
export function recordLiveDashboard(
  port: number,
  url: string,
  dir: string = liveDashboardDir()
): () => void {
  const file = recordPath(dir, port)
  const record: LiveDashboardRecord = {
    url,
    pid: process.pid,
    startedAt: Date.now(),
    cwd: process.cwd()
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  fs.writeFileSync(file, JSON.stringify(record), { mode: 0o600 })
  const remove = () => {
    process.removeListener('exit', remove)
    try {
      const current = JSON.parse(fs.readFileSync(file, 'utf8')) as {
        pid?: number
      }
      // A later backend on the same port owns the file now.
      if (current.pid === process.pid) {
        fs.rmSync(file, { force: true })
      }
    } catch {
      /* already gone */
    }
  }
  process.once('exit', remove)
  return remove
}

// Only this user's backends write records, so a pid now owned by another user (EPERM) is a different process.
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function isRecord(value: unknown): value is LiveDashboardRecord {
  const record = value as Partial<LiveDashboardRecord> | null
  return (
    typeof record?.url === 'string' &&
    /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):\d+$/.test(record.url) &&
    typeof record.pid === 'number' &&
    typeof record.startedAt === 'number'
  )
}

/** The running dashboards, latest first; a record whose backend has died is removed. */
export function liveDashboards(
  dir: string = liveDashboardDir()
): LiveDashboardRecord[] {
  let names: string[]
  try {
    names = fs.readdirSync(dir).filter((name) => /^\d+\.json$/.test(name))
  } catch {
    return []
  }
  const records: LiveDashboardRecord[] = []
  for (const name of names) {
    const file = path.join(dir, name)
    try {
      const record: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (isRecord(record) && isAlive(record.pid)) {
        records.push(record)
      } else {
        fs.rmSync(file, { force: true })
      }
    } catch {
      /* unreadable: another process is writing it */
    }
  }
  return records.sort((a, b) => b.startedAt - a.startedAt)
}
