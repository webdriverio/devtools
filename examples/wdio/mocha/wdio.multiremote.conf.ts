import { config as base } from './wdio.conf.js'

const chrome = {
  browserName: 'chrome',
  'goog:chromeOptions': {
    args: [
      '--headless',
      '--disable-gpu',
      '--remote-allow-origins=*',
      '--window-size=1600,900',
      // Chrome's password-leak check drops all WebDriver input after the demo credential is submitted; see `examples/CLAUDE.md`.
      '--host-resolver-rules=MAP passwordsleakcheck-pa.googleapis.com 127.0.0.1'
    ]
  }
}

// Reuses the mocha config's service block, so DEVTOOLS_MODE and the trace options behave the same.
export const config: WebdriverIO.Config = {
  ...base,
  specs: ['./multiremote/**/*.e2e.ts'],
  maxInstances: 1,
  // The global Config type only models the array form of capabilities; WDIO accepts this object form for multiremote.
  capabilities: {
    shopper: { capabilities: chrome },
    admin: { capabilities: chrome }
  } as unknown as WebdriverIO.Config['capabilities']
}
