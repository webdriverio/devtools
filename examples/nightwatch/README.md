# Nightwatch DevTools Example

This example demonstrates the `@wdio/nightwatch-devtools` plugin in action.

## Prerequisites

Make sure you have Chrome/Chromium installed on your system. With `webdriver.server_path` unset, as in this example, and no `chromedriver` npm package installed, Nightwatch resolves a chromedriver that matches your Chrome through Selenium Manager.

## Setup

1. Install dependencies:
```bash
pnpm install
```

2. Build the plugin and the workspace packages it needs (the backend, the UI and the page script), from the repo root:
```bash
pnpm --filter "@wdio/nightwatch-devtools..." build
```

## Running the Example

Run the example tests with the DevTools UI, from the repo root:

```bash
DEVTOOLS_MODE=live pnpm demo:nightwatch
```

Without `DEVTOOLS_MODE=live` the example runs in trace mode: it opens no UI and writes a trace archive instead (see [Trace mode](../../packages/nightwatch-devtools/README.md#trace-mode)).

## What Happens

When you run the example in live mode, the plugin will:

1. ✓ Start the DevTools backend server on port 3000 (or the next free port)
2. ✓ Open the DevTools UI in a new browser window
3. ✓ Run your Nightwatch tests
4. ✓ Stream all commands, logs, and results to the UI in real-time
5. ✓ Keep the UI open until you close the browser window

## What You'll See in the DevTools UI

- **Commands Tab**: Every Nightwatch command executed (url, click, assert, etc.)
- **Console Tab**: Browser console logs
- **Network Tab**: All HTTP requests made during tests
- **Tests Tab**: Test suite structure and results (pass/fail)
- **Metadata Tab**: Session information and test timing
- **Sources Tab**: Test file sources
- **Logs Tab**: Framework logs and debugging information

## Zero Test Changes Required

Notice the test files in `bdd/` have **zero DevTools-specific code**. They're pure Nightwatch tests. The plugin automatically:
- Hooks into Nightwatch's lifecycle
- Captures all test data
- Sends it to the DevTools backend
- Updates the UI in real-time

## Configuration

The plugin is wired through the `globals` field. All options are optional; see the [option reference](../../packages/nightwatch-devtools/README.md#reference).

### Minimal (Default)

```javascript
// nightwatch.conf.cjs
const nightwatchDevtools = require('@wdio/nightwatch-devtools').default

module.exports = {
  test_settings: {
    default: {
      globals: nightwatchDevtools({})
    }
  }
}
```

### Custom Port

```javascript
globals: nightwatchDevtools({
  port: 4000,
  hostname: 'localhost'
})
```

## Troubleshooting

### "Failed to connect to ChromeDriver"

Don't install the `chromedriver` npm package: Nightwatch uses it before Selenium Manager, just as Selenium Manager prefers a chromedriver on `PATH`, and either one fails when its major version differs from Chrome's. If Selenium Manager cannot fetch a driver (for example, offline), download the one matching your Chrome from [Chrome for Testing](https://googlechromelabs.github.io/chrome-for-testing/) and point `webdriver.server_path` in `nightwatch.conf.cjs` at it.

### "Module not found"

Build the plugin and its workspace dependencies:
```bash
pnpm --filter "@wdio/nightwatch-devtools..." build
```

### Port Already in Use

The backend moves to the next free port when the configured one is taken. To choose the port yourself, set it in the config:
```javascript
globals: nightwatchDevtools({ port: 4000 })
```
