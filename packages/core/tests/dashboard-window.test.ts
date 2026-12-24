import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import {
  closeDashboardWindow,
  dashboardLaunchCommand
} from '../src/dashboard-window.js'

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const ARGS = ['--user-data-dir=/tmp/x', 'http://localhost:3000']

describe('dashboardLaunchCommand', () => {
  it('opens behind the current window on macOS when the browser under test must keep the front', () => {
    expect(dashboardLaunchCommand(CHROME, ARGS, true, 'darwin')).toEqual({
      command: 'open',
      args: [
        '-n',
        '-g',
        '-a',
        '/Applications/Google Chrome.app',
        '--args',
        ...ARGS
      ]
    })
  })

  it('invokes the binary directly otherwise', () => {
    expect(dashboardLaunchCommand(CHROME, ARGS, false, 'darwin')).toEqual({
      command: CHROME,
      args: ARGS
    })
    expect(
      dashboardLaunchCommand('/usr/bin/google-chrome', ARGS, true, 'linux')
    ).toEqual({
      command: '/usr/bin/google-chrome',
      args: ARGS
    })
  })
})

// Regression: each live run left its Chrome profile, tens of megabytes, in the temp folder.
describe('closeDashboardWindow', () => {
  it('removes the profiles so named and leaves the others', async () => {
    const profile = (name: string) =>
      fs.mkdtempSync(path.join(os.tmpdir(), name))
    const mine = profile('dashboard-window-test-a-')
    const other = profile('dashboard-window-test-b-')
    fs.writeFileSync(path.join(mine, 'Local State'), '')

    closeDashboardWindow('dashboard-window-test-a-')

    await vi.waitFor(() => expect(fs.existsSync(mine)).toBe(false), 8000)
    expect(fs.existsSync(other)).toBe(true)
    fs.rmSync(other, { recursive: true })
  }, 10000)
})
