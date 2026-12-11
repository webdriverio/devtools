// Live dashboard run of a test that flakes on the order its page sees events
// in, against the local racy site this config starts (examples/README.md).
const path = require('node:path')
const nightwatchDevtools = require('@wdio/nightwatch-devtools').default

const RACE_PORT = Number(process.env.RACE_PORT) || 4570

const devtools = nightwatchDevtools({
  mode: 'live',
  bidi: true,
  // recordOrder: Replay network in Compare replays the answers in the order the preserved run saw them.
  recordOrder: true
})

module.exports = {
  src_folders: [path.resolve(__dirname, 'race')],
  output_folder: false,
  webdriver: { start_process: true, port: 9516 },
  test_settings: {
    default: {
      launch_url: `http://127.0.0.1:${RACE_PORT}/`,
      desiredCapabilities: {
        browserName: 'chrome',
        webSocketUrl: true,
        'goog:chromeOptions': {
          args: ['--headless', '--window-size=1600,900']
        }
      },
      globals: {
        ...devtools,
        // The site serves until the run exits; a dashboard rerun finds it still serving.
        async before() {
          try {
            const { startRaceSite } = await import('../race-site/server.mjs')
            await startRaceSite(RACE_PORT)
          } catch (error) {
            if (error.code !== 'EADDRINUSE') {
              throw error
            }
          }
          await devtools.before.call(this)
        }
      }
    }
  }
}
