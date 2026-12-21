// Simple import - just require the package
const path = require('node:path')
const nightwatchDevtools = require('@wdio/nightwatch-devtools').default

const MODE = ['live', 'telemetry'].includes(process.env.DEVTOOLS_MODE)
  ? process.env.DEVTOOLS_MODE
  : 'trace'

module.exports = {
  // Resolve relative to this config file so the path holds regardless of CWD.
  src_folders: [path.resolve(__dirname, 'bdd')],
  output_folder: false, // Skip generating nightwatch reports for this example
  // Add custom reporter to capture commands
  custom_commands_path: [],
  custom_assertions_path: [],

  webdriver: {
    start_process: true,
    // server_path: '/opt/homebrew/bin/chromedriver',
    port: 9515
  },

  test_settings: {
    default: {
      // Ensure all tests run even if one fails
      skip_testcases_on_fail: false,

      desiredCapabilities: {
        browserName: 'chrome',
        // Required for chromedriver to expose the BiDi WebSocket channel.
        // Without this, attachBidiHandlers silently fails and the perf-log
        // fallback takes over.
        webSocketUrl: true,
        'goog:chromeOptions': {
          args: [
            '--headless',
            // Chrome's password-leak check silently stops delivering ALL
            // WebDriver-synthesized input to the tab ~1s after a breached
            // credential is submitted (tomsmith/SuperSecretPassword! is in the
            // corpus). Blocking only that host prevents it; see examples/CLAUDE.md.
            '--host-resolver-rules=MAP passwordsleakcheck-pa.googleapis.com 127.0.0.1',
            '--no-sandbox',
            '--disable-dev-shm-usage',
            '--window-size=1600,900'
          ]
        },
        'goog:loggingPrefs': { performance: 'ALL' }
      },
      // bidi: opt-in WebDriver BiDi capture for console + network. When
      // attached, the per-command Chrome perf-log network path is gated off to
      // avoid duplicate entries.
      globals: nightwatchDevtools({
        port: 3000,
        // ── Config ladder — change ONLY this block per rung ───────────────
        // 1 live:     mode: 'live'
        // 2 trace:    mode: 'trace'
        // 3 per-test: mode: 'trace', traceGranularity: 'test'
        // 4 fail:     mode: 'trace', traceGranularity: 'test', tracePolicy: 'retain-on-failure'
        // 5 retry:    mode: 'trace', traceGranularity: 'test', tracePolicy: 'on-first-retry'
        //             (rung 5 needs retries → run `pnpm demo:nightwatch:retry`)
        // NOTE: the BDD describe/it interface fires the plugin's beforeEach once
        // per module (no per-`it` hook), so traceGranularity:'test' collapses to
        // a single session-scoped slice here. See packages/nightwatch-devtools/CLAUDE.md § Known debt.
        // Trace by default (regen/demo); DEVTOOLS_MODE=live flips to live for live-parity recording.
        mode: MODE,
        // Live and telemetry modes warn that they ignore this, so set it only for trace.
        ...(MODE === 'trace' ? { traceGranularity: 'session' } : {}),
        // tracePolicy: 'retain-on-first-failure',
        bidi: true,
        // DEVTOOLS_EXAMPLE_SECRET='SuperSecretPassword!' redacts the demo password from the dashboard and the trace.
        secrets: process.env.DEVTOOLS_EXAMPLE_SECRET
          ? [{ env: 'DEVTOOLS_EXAMPLE_SECRET' }]
          : [],
        // DEVTOOLS_MODE=live DEVTOOLS_MCP=1 lets an AI use the dashboard over MCP.
        mcp: process.env.DEVTOOLS_MCP === '1'
      })
    }
  }
}
