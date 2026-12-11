import { DEFAULT_RACE_PORT, startRaceSite } from '../../race-site/server.mjs'

// Live dashboard run of a test that flakes on the order its page sees events
// in, against the local racy site this config starts (examples/README.md).
const RACE_PORT = Number(process.env.RACE_PORT) || DEFAULT_RACE_PORT

export const config: WebdriverIO.Config = {
  runner: 'local',
  specs: ['./race/**/*.e2e.ts'],
  exclude: [],
  maxInstances: 1,
  capabilities: [
    {
      browserName: 'chrome',
      'goog:chromeOptions': {
        args: [
          '--headless',
          '--disable-gpu',
          '--remote-allow-origins=*',
          '--window-size=1600,900'
        ]
      }
    }
  ],
  logLevel: 'warn',
  bail: 0,
  baseUrl: `http://127.0.0.1:${RACE_PORT}`,
  waitforTimeout: 10000,
  connectionRetryTimeout: 120000,
  connectionRetryCount: 3,
  // recordOrder: Replay network in Compare replays the answers in the order the preserved run saw them.
  services: [['devtools', { mode: 'live' as const, recordOrder: true }]],
  framework: 'mocha',
  reporters: ['spec'],
  mochaOpts: {
    ui: 'bdd',
    timeout: 60000
  },
  // The site serves until the launcher exits: the dashboard's reruns run in this launcher after the first pass ends.
  onPrepare: async () => {
    try {
      await startRaceSite(RACE_PORT)
    } catch (error) {
      // A cold dashboard rerun starts a second launcher while the first one's site still serves.
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') {
        throw error
      }
    }
  }
}
