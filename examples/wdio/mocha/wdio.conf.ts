// WebdriverIO + Mocha. The Cucumber example beside this one uses the same
// capabilities and the same service block; only the framework and the spec
// layout differ.
//
// Every devtools option below reads from the environment, so ONE config walks
// the whole live→trace→per-test→retention ladder without being edited:
//
//   pnpm demo:wdio:mocha                                    live
//   DEVTOOLS_MODE=trace pnpm demo:wdio:mocha                one zip per run
//   DEVTOOLS_MODE=trace DEVTOOLS_TRACE_GRANULARITY=test …   one zip per test
//   … DEVTOOLS_TRACE_POLICY=retain-on-failure               keep only failures
//   DEVTOOLS_MCP=1 pnpm demo:wdio:mocha                     live, and an AI can use the dashboard over MCP
//
// Retries are the one rung that needs its own config, because they change the
// runner and not just the service: `pnpm demo:wdio:retry`.
export const config: WebdriverIO.Config = {
  runner: 'local',
  specs: ['./specs/**/*.e2e.ts'],
  exclude: [],
  // Live mode drives a single-session dashboard; >1 worker streams two sessions
  // into it at once and neither renders cleanly. One instance = readable demo.
  maxInstances: 1,
  capabilities: [
    {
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
  ],
  logLevel: 'warn',
  bail: 0,
  baseUrl: 'http://localhost',
  waitforTimeout: 10000,
  connectionRetryTimeout: 120000,
  connectionRetryCount: 3,
  services: [
    [
      'devtools',
      {
        mode: (process.env.DEVTOOLS_MODE === 'trace' ||
        process.env.DEVTOOLS_MODE === 'telemetry'
          ? process.env.DEVTOOLS_MODE
          : 'live') as 'live' | 'trace' | 'telemetry',
        // Live and telemetry modes warn that they ignore these, so set them only for trace.
        ...(process.env.DEVTOOLS_MODE === 'trace'
          ? {
              traceGranularity: (process.env.DEVTOOLS_TRACE_GRANULARITY ??
                'session') as 'session' | 'spec' | 'test',
              tracePolicy: (process.env.DEVTOOLS_TRACE_POLICY ?? 'on') as
                | 'on'
                | 'retain-on-failure'
                | 'retain-on-first-failure'
                | 'on-first-retry'
                | 'on-all-retries'
                | 'retain-on-failure-and-retries',
              // Dense screencast frames written into the trace; on by default, and the
              // heaviest part of a session's teardown. DEVTOOLS_FILMSTRIP=off measures
              // the trace without them.
              filmstrip: process.env.DEVTOOLS_FILMSTRIP !== 'off'
            }
          : {}),
        // Live mode warns that it ignores the manifest option, so it is set only for trace and telemetry.
        ...(process.env.DEVTOOLS_MODE === 'trace' ||
        process.env.DEVTOOLS_MODE === 'telemetry'
          ? { emitArtifactsManifest: true }
          : {}),
        // DEVTOOLS_EXAMPLE_SECRET='SuperSecretPassword!' redacts the demo password from the dashboard and the trace.
        secrets: process.env.DEVTOOLS_EXAMPLE_SECRET
          ? [{ env: 'DEVTOOLS_EXAMPLE_SECRET' }]
          : [],
        mcp: process.env.DEVTOOLS_MCP === '1'
      }
    ]
  ],
  framework: 'mocha',
  reporters: ['spec'],
  mochaOpts: {
    ui: 'bdd',
    timeout: 60000
  }
}
