import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'

/** Arguments that give the dashboard a Chrome of its own, apart from any the user has open. */
export function dashboardChromeArgs(
  userDataDir: string,
  url: string
): string[] {
  return [
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1600,1200',
    '--new-window',
    url
  ]
}

/** The process to spawn for the dashboard window. On macOS a window that must
 *  not take the front goes through `open -g`, with `-n` so the isolated
 *  `--user-data-dir` still gets its own Chrome rather than merging into one
 *  already running; everywhere else the binary is invoked directly. */
export function dashboardLaunchCommand(
  chromeBin: string,
  chromeArgs: string[],
  keepFocus: boolean,
  platform: NodeJS.Platform = process.platform
): { command: string; args: string[] } {
  const app = chromeBin.match(/^(.*\.app)\/Contents\/MacOS\//)?.[1]
  if (keepFocus && platform === 'darwin' && app) {
    return {
      command: 'open',
      args: ['-n', '-g', '-a', app, '--args', ...chromeArgs]
    }
  }
  return { command: chromeBin, args: chromeArgs }
}

/** An installed Chrome or Chromium, or null. */
export function findChromeBinary(): string | null {
  const candidates =
    process.platform === 'darwin'
      ? [
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          '/Applications/Google Chrome Beta.app/Contents/MacOS/Google Chrome Beta',
          '/Applications/Chromium.app/Contents/MacOS/Chromium',
          `${os.homedir()}/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`
        ]
      : process.platform === 'win32'
        ? [
            'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
            'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
            `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`
          ]
        : [
            '/usr/bin/google-chrome',
            '/usr/bin/google-chrome-stable',
            '/usr/bin/chromium-browser',
            '/usr/bin/chromium'
          ]
  for (const c of candidates) {
    if (c && fs.existsSync(c)) {
      return c
    }
  }
  return null
}

// Chrome still writes to its profile while it closes, and by then this process is gone. The prefix comes by env, so no command line but Chrome's own holds it.
const CLOSE_SCRIPT =
  "const fs = require('fs'), os = require('os'), path = require('path'); const prefix = process.env.DASHBOARD_PROFILE; const kill = require('child_process').spawnSync('pkill', ['-f', '--', '--user-data-dir=.*' + prefix]); if (!kill.error) setTimeout(() => { for (const name of fs.readdirSync(os.tmpdir())) if (name.startsWith(prefix)) try { fs.rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch {} }, 1000)"

/**
 * Close the dashboard windows whose profile folder, in the temp folder, starts
 * with this name, and remove those folders. Done by a process of its own, so it
 * can be the last thing a run does, an `exit` handler included. Where there is
 * no `pkill` (Windows) it does nothing: a Chrome still open needs its folder.
 */
export function closeDashboardWindow(profilePrefix: string): void {
  // Its own process group, or the Ctrl-C being handled kills it before it closes the window.
  spawn(process.execPath, ['-e', CLOSE_SCRIPT], {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, DASHBOARD_PROFILE: profilePrefix }
  }).unref()
}
