# @wdio/selenium-devtools

> Selenium WebDriver adapter for [WebdriverIO DevTools](../../README.md) — runner-agnostic visual debugging UI for any `selenium-webdriver` test, regardless of the test runner.

```bash
npm install @wdio/selenium-devtools
```

Works with **Mocha**, **Jest**, **Cucumber**, or plain `node script.js` — the plugin auto-detects the runner and wires test boundaries accordingly.

---

## Quick Start

**1. Install the package** in your Selenium project:

```bash
npm install @wdio/selenium-devtools
```

**2. Import it in your test file.** The import has a side effect: it patches Selenium's `Builder`, `WebDriver` and `WebElement` prototypes as it loads. Every import finishes before your test code runs, so its position relative to `selenium-webdriver` doesn't matter:

```javascript
import '@wdio/selenium-devtools'
import { Builder, By } from 'selenium-webdriver'
```

**3. Run your tests as you normally do** — `mocha`, `jest`, `npm test`, whatever you use today. A new Chrome window opens automatically with the DevTools UI showing your test's commands, screenshots, console logs, and network activity in real time.

That's it. No other code changes required for Mocha / Jest / Cucumber.

---

## Setup per runner

Each block below is a **complete, copy-paste-ready example** including the `DevTools.configure(...)` call. Pick the runner you use, drop the snippet into your project, and run it. These mirror the working examples in [`examples/selenium-js/`](../../examples/selenium-js).

### Mocha

```javascript
// tests/example.test.js
import { strict as assert } from 'node:assert'
import { Builder, By, until } from 'selenium-webdriver'
import { DevTools } from '@wdio/selenium-devtools'

DevTools.configure({
  screencast: { enabled: true, quality: 70, maxWidth: 1280, maxHeight: 720 }
})

describe('smoke test', function () {
  let driver

  before(async function () {
    driver = await new Builder().forBrowser('chrome').build()
  })

  after(async function () {
    if (driver) {
      await driver.quit()
    }
  })

  it('loads the login page and reads the heading', async function () {
    await driver.get('https://the-internet.herokuapp.com/login')
    const heading = await driver.wait(until.elementLocated(By.css('h2')), 10000)
    assert.equal(await heading.getText(), 'Login Page')
  })
})
```

Run it:

```bash
mocha --timeout 60000 tests/example.test.js
```

> Alternative: skip the per-file import and use `mocha --require @wdio/selenium-devtools` to load the plugin once for the whole run. You'll still need a separate one-time `DevTools.configure(...)` call somewhere if you want non-default options.

### Jest

```javascript
// test/example.js
import { DevTools } from '@wdio/selenium-devtools'
import { Builder, By, until } from 'selenium-webdriver'

DevTools.configure({
  screencast: { enabled: true, quality: 70, maxWidth: 1280, maxHeight: 720 }
})

describe('login flow', () => {
  let driver

  beforeEach(async () => {
    driver = await new Builder().forBrowser('chrome').build()
  }, 60000)

  afterEach(async () => {
    if (driver) {
      await driver.quit()
    }
  })

  test('logs in with valid credentials', async () => {
    await driver.get('https://the-internet.herokuapp.com/login')
    await driver.findElement(By.id('username')).sendKeys('tomsmith')
    await driver.findElement(By.id('password')).sendKeys('SuperSecretPassword!')
    await driver.findElement(By.css('button[type="submit"]')).click()

    await driver.wait(until.urlContains('/secure'), 10000)
    const flash = await driver.findElement(By.id('flash'))
    expect(await flash.getText()).toMatch(/You logged into a secure area/i)
  }, 60000)
})
```

`jest.config.json`:

```json
{
  "testEnvironment": "node",
  "testMatch": ["<rootDir>/test/example.js"],
  "testTimeout": 60000,
  "transform": {}
}
```

Run it (ESM needs the experimental flag):

```bash
NODE_OPTIONS=--experimental-vm-modules jest --config jest.config.json
```

### Cucumber

Cucumber's split layout means three small files — one to configure the plugin, one for World/hooks, and one for step definitions. They mirror [`examples/selenium-js/cucumber/`](../../examples/selenium-js/cucumber).

`features/support/setup.js` — load the plugin and configure once:

```javascript
import { DevTools } from '@wdio/selenium-devtools'

DevTools.configure({
  screencast: { enabled: true, quality: 70, maxWidth: 1280, maxHeight: 720 }
})
```

`features/support/world.js` — driver lifecycle (Before / After):

```javascript
import {
  setWorldConstructor,
  World,
  Before,
  After,
  setDefaultTimeout
} from '@cucumber/cucumber'
import { Builder } from 'selenium-webdriver'

setDefaultTimeout(60000)

class CustomWorld extends World {
  constructor (options) {
    super(options)
    this.driver = null
  }
}

setWorldConstructor(CustomWorld)

Before(async function () {
  this.driver = await new Builder().forBrowser('chrome').build()
})

After(async function () {
  if (this.driver) {
    await this.driver.quit()
    this.driver = null
  }
})
```

`cucumber.json` — wire the setup file in first so the plugin patches Selenium before any step runs:

```json
{
  "default": {
    "import": [
      "features/support/setup.js",
      "features/support/world.js",
      "features/support/steps.js"
    ],
    "paths": ["features/*.feature"],
    "format": ["progress"]
  }
}
```

Run it:

```bash
cucumber-js --config cucumber.json
```

### Plain Node script (no test runner)

If you run `node tests/google.test.js` directly (no Mocha, no Jest), there's no runner for the plugin to auto-hook. You get a single "Selenium Session" test in the dashboard by default, standing for the whole script: when the script ends it is closed as passed (or keeps the state it already had) and its suite is finalized, so the dashboard shows the run as finished. A script that quits its driver and builds another is still that one test. To get a named test boundary instead, call `DevTools.startTest` / `endTest` around your work; a test opened with `startTest` is closed by your own `endTest`, not at script end. Commands the script runs before its first `startTest` stay in the "Selenium Session" test, which ends when that first test starts:

```javascript
// tests/google.test.js
import { DevTools } from '@wdio/selenium-devtools'
import { Builder, By, until, Key } from 'selenium-webdriver'

DevTools.configure({
  screencast: { enabled: true, quality: 70, maxWidth: 1280, maxHeight: 720 },
  headless: false
})

async function run () {
  DevTools.startTest('search Google for Selenium')   // optional — names the test row

  const driver = await new Builder().forBrowser('chrome').build()
  try {
    await driver.get('https://www.google.com')
    const searchBox = await driver.findElement(By.name('q'))
    await searchBox.sendKeys('Selenium WebDriver JavaScript', Key.ENTER)
    await driver.wait(until.titleContains('Selenium'), 10000)

    DevTools.endTest('passed')
  } catch (err) {
    DevTools.endTest('failed')
    throw err
  } finally {
    await driver.quit()
  }
}

run()
```

Run it:

```bash
node tests/google.test.js
```

> Only use `startTest` / `endTest` for plain Node scripts. Under Mocha / Jest / Cucumber the plugin already knows when each test starts and ends — calling these manually would create duplicate rows in the dashboard.

---

## Configuration

The runner snippets above use a typical config:

```javascript
DevTools.configure({
  screencast: { enabled: true, quality: 70, maxWidth: 1280, maxHeight: 720 }
})
```

Here's what every option does, in plain language. **All are optional** — the plugin runs fine with `DevTools.configure({})` or no configure call at all.

> `port` and `hostname` only take effect before the backend starts, which happens when the first driver is built, so call `DevTools.configure(...)` before that; a later call ignores them with a warning. A rerun keeps its parent's backend whatever they say.

> **For CI**, set both `headless: true` (hide the test browser) and `openUi: false` (don't try to open the dashboard window). The backend stays running on the configured port so you can still open the UI later.

#### `screencast` — record a video of the browser
**Default:** off. Set `{ enabled: true }` to record a `.webm` video for every browser session. Watch it back in the "Screencast" tab in the dashboard.

```javascript
DevTools.configure({
  screencast: { enabled: true, quality: 70 }
})
```

Detailed sub-options: `quality` (0–100 JPEG quality, default 70), `maxWidth`/`maxHeight` (frame size, default 1280×720), `captureFormat` (`'jpeg'` or `'png'`), `pollIntervalMs` (used for non-Chrome browsers; default 200ms).

Uses Chrome DevTools Protocol push mode when the session's capabilities advertise a CDP endpoint (`se:cdp`, or a `debuggerAddress` under `goog:chromeOptions` / `ms:edgeOptions`), which local and Grid Chromium sessions do, or when `SELENIUM_REMOTE_URL` points at a Grid; every other session (Firefox, Safari, Appium) goes straight to screenshot polling with no config change. A CDP connection that fails anyway also falls back to polling.

#### `headless` — hide the test browser window
**Default:** `false` (the test browser is visible). Set to `true` to run the **test** browser without a window — useful for CI servers or when the popping window is annoying. The dashboard window is unaffected and still opens.

```javascript
DevTools.configure({ headless: true })
```

> Caveat: this injects `--headless=old` into Chrome options. `--headless=new` (Chrome's newer headless mode) is intentionally **not** used because it produces all-black frames in the video recording.

#### `openUi` — should the dashboard auto-open?
**Default:** `true`. Set to `false` if you don't want the plugin to launch a Chrome window for the dashboard — handy for CI where there's no display. The backend still runs at `http://localhost:3000`; you can open it manually if you want.

```javascript
DevTools.configure({ openUi: false })
```

#### `port` and `hostname` — change where the dashboard runs
**Defaults:** port `3000`, hostname `'localhost'`. If port 3000 is already taken, the plugin automatically tries 3001, 3002, etc., so you usually don't need to touch these.

```javascript
DevTools.configure({ port: 4000, hostname: '0.0.0.0' })
```

#### `captureScreenshots` — turn off per-command screenshots
**Default:** `true` (in live mode, a screenshot is taken after every Selenium command; a trace takes its own pictures and ignores this option). Set to `false` for faster tests on long suites where you don't need visual debugging.

```javascript
DevTools.configure({ captureScreenshots: false })
```

#### `rerunCommand` — customize the dashboard's "rerun this test" button
**Default:** auto-detected from your `npm`/`pnpm`/`yarn` script + the runner's filter flag (e.g. Mocha's `--grep`, Jest's `--testNamePattern`). Override if your invocation needs something special. Use `{{testName}}` where the test name should be substituted.

```javascript
DevTools.configure({ rerunCommand: 'npm test -- --grep "{{testName}}"' })
```

#### `mode` — live UI vs. headless trace.zip
**Default:** `'live'` (launches the dashboard window). Set to `'trace'` to skip the dashboard entirely and write a `trace-<sessionId>.zip` under a `test-results/` directory at session end (the base dir resolves from the test file's directory → the config directory → cwd) — meant for CI / offline replay / agentic diffing. For `traceGranularity: 'test'` the per-test artifact lands at `test-results/<spec>-<title>-<browser>[-retryN]/trace.zip`. `screencast.enabled` is ignored in trace mode: `filmstrip` and `video` decide what is recorded, and the screencast tuning fields still apply.

Set to `'telemetry'` for a run that only reports its results: no backend, no dashboard window, no trace zip, and no per-action DOM, screenshot or screencast capture. The test lifecycle still runs, and the artifacts manifest (`devtools-artifacts-<sessionId>.json`, carrying the run id and each attempt's trace id) is written at session end. Use it when the results go to an OpenTelemetry or other external sink and nothing needs a replayable trace.

```javascript
DevTools.configure({ mode: 'trace' })
```

The run prints the path of every trace it kept.

#### `traceGranularity` — one trace per session, spec, or test
**Default:** `'session'`. `'spec'` writes one trace per spec file; `'test'` writes one per test into `test-results/<spec>-<title>-<browser>[-retryN]/trace.zip` — the smallest, most navigable artifacts and the best pairing with `tracePolicy`. Trace mode only.

```javascript
DevTools.configure({ mode: 'trace', traceGranularity: 'test' })
```

#### `tracePolicy` — which traces to keep
**Default:** `'on'` (keep every trace). Pairs with `traceGranularity: 'test'`. The other values keep only failing / retried tests: `'retain-on-failure'`, `'retain-on-first-failure'`, `'on-first-retry'`, `'on-all-retries'`, `'retain-on-failure-and-retries'`. Trace mode only.

#### `traceFormat` — zip vs. unpacked directory
**Default:** `'zip'` (a single `trace-<sessionId>.zip`). `'ndjson-directory'` writes the same `trace.trace` + `trace.network` + `resources/` layout unpacked into `trace-<id>/`, skipping the unzip step for scripted / agentic consumers. Trace mode only.

#### `filmstrip` — dense scrubbable screencast in the trace
**Default:** `true`. Records a continuous screencast (CDP push on Chrome, screenshot polling elsewhere) into the trace so the player timeline scrubs frame-by-frame. On by default in trace mode; set `false` to record just one frame per action. Trace mode only. The polling recorder skips a tick while a command or a per-action capture holds the driver (once the newest frame is three intervals old it polls anyway, so the longest gap is about three intervals plus one screenshot; never during a click, typing or a capture), and keeps each per-action capture's screenshot as a frame, so its polls do not queue in front of the test.

```javascript
DevTools.configure({ mode: 'trace', filmstrip: true })
```

#### `screenshot` and `video` — per-test artifacts
**Default:** `'off'` for both. Trace mode + `traceGranularity: 'test'`. `screenshot` (`'on'` / `'only-on-failure'`) captures a per-test PNG; `video` (a retention policy) slices a per-test `.webm`. When an `allure-js-commons` runner adapter is active they're attached inline to the Allure report; otherwise they're written to `test-results/` and recorded in the manifest.

#### `emitArtifactsManifest` — machine-readable artifact index
**Default:** off, **auto-enabled** when an `allure-js-commons` runtime is active. Writes `devtools-artifacts-<sessionId>.json` next to the trace so reporters / CI can discover the produced artifacts. Set explicitly to force on/off. Trace mode only.

#### `captureAssertions` — record assertions as action rows
**Default:** `true`. Captures assertions, passing and failing, as rows in the trace's Actions and Errors views. Set `false` to opt out.

- `node:assert`: `assert.equal(actual, expected)` becomes an `assert.equal` row.
- jest's global `expect`: each matcher is a row named after the call, such as `expect.toBe`, `expect.not.toBe` or `expect.resolves.toEqual`. A failing row carries the matcher's message and the values it compared. An `expect` a spec imports (`import { expect } from '@jest/globals'`) is not captured.
- chai: `expect(x).to.equal(y)` and `x.should.equal(y)` become `expect.equal` rows (`expect.not.equal` when negated), `assert.equal(a, b)` an `assert.equal` row, and `assert(value, message)` an `assert` row. The copy of chai the specs resolve is captured; nothing is installed for a project that doesn't use chai.

An assertion on a value read from the page (`expect(await heading.getText()).toBe('Welcome')`) targets the element it was read from.

See [Trace mode](../../README.md#-trace-mode-tracezip) in the root README for the trace.zip layout and consumer notes, and [Viewing traces](#viewing-traces) below for the player.

`DEVTOOLS_CAPTURE_TIMING=1` on a trace-mode run times every per-action capture. When the trace is written, the run prints a per-probe table to stderr and appends the raw records to `capture-timing-<pid>.ndjson` beside the trace. It only measures; see [Measuring capture cost](../../README.md#measuring-capture-cost).

---

## Common recipes

| I want to… | Configuration |
|---|---|
| Record a video of every test | `DevTools.configure({ screencast: { enabled: true } })` |
| Run in CI without opening the dashboard window | `DevTools.configure({ openUi: false })` |
| Hide the test browser (CI / headless) | `DevTools.configure({ headless: true })` |
| Faster tests; skip screenshots | `DevTools.configure({ captureScreenshots: false })` |
| Move the dashboard off port 3000 | `DevTools.configure({ port: 4000 })` |
| All of the above for CI | `DevTools.configure({ headless: true, openUi: false, screencast: { enabled: true } })` |

---

## Viewing traces

Open any trace `.zip` in the first-party player — the same DevTools UI in a dedicated **player** mode:

```bash
pnpm show-trace path/to/trace.zip     # from this repo
npx show-trace path/to/trace.zip      # in a project that installs the adapter
```

The `show-trace` bin ships with `@wdio/selenium-devtools`, so `npx show-trace <zip>` works in any project that installs it — no extra dependency.

Because the Selenium adapter captures the page's **DOM mutation stream** and a per-command element / accessibility snapshot alongside each screenshot, a Selenium trace drives the player's full feature set:

- **DOM time-travel** — the browser pane rebuilds the live page DOM as of the selected command (reconstructed per navigation from the captured mutations), not just a static screenshot.
- **A11y tab + element overlay** — inspect the accessibility tree for the selected action; hover the snapshot to outline elements and click a box to copy its locator ("pick locator").
- **Transcript tab + Copy-for-LLM** — a Markdown rendering of the run (actions, selectors, values) ready to paste into an agent or LLM.
- **Cucumber Feature → Scenario → Step nesting** — Gherkin steps render as a collapsible tree.
- **Timeline**: what the page showed at each moment (dense with `filmstrip: true`), a track of the actions, a draggable playhead and playback controls. Pointing at it shows the page at that moment, larger.
- **Errors, Console, Network, and Source** panels per action.

The trace uses a portable NDJSON schema, so the same `.zip` (or `ndjson-directory`) also opens in other compatible trace viewers, and — when an `allure-js-commons` runner adapter is active — per-test traces / screenshots / videos attach inline to the Allure report.

---

## Reference

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `port` | `number` | `3000` | Port for the DevTools backend server. Auto-incremented if already in use. |
| `hostname` | `string` | `'localhost'` | Hostname the backend server binds to. |
| `openUi` | `boolean` | `true` | Auto-open the DevTools UI in a new Chrome window. Set `false` for CI. |
| `captureScreenshots` | `boolean` | `true` | Capture a screenshot after every WebDriver command. Live mode only. |
| `headless` | `boolean` | `false` | Run the **test** browser headless (injects `--headless=old`). The DevTools UI window is unaffected. |
| `screencast` | `ScreencastOptions` | `{ enabled: false }` | Per-session `.webm` video recording. See sub-options below. |
| `rerunCommand` | `string` | auto | Command template for per-test rerun. `{{testName}}` is substituted. Auto-derived from runner argv if omitted. |
| `parallel` | `number` | `3` | How many suites **Run failed** and **Run all** in the dashboard run at once with its Parallel switch on. `1` runs them one after the other and hides the switch. Not set, a phone runs one at a time. |
| `watch` | `boolean` | `true` | Live mode. After a rerun from the dashboard, each save of a source file runs it again. `false` turns this off. |
| `mode` | `'live' \| 'trace' \| 'telemetry'` | `'live'` | `live` opens the DevTools UI; `trace` skips it and writes a portable trace artifact instead; `telemetry` skips the UI and writes no trace, only the artifacts manifest (see above). Overrides `openUi`. |
| `traceFormat` | `'zip' \| 'ndjson-directory'` | `'zip'` | Trace artifact layout — a single `.zip` or an unpacked directory. Trace mode only. |
| `traceGranularity` | `'session' \| 'spec' \| 'test'` | `'session'` | One trace per session / spec file / test. `'test'` writes each to `test-results/<spec>-<title>-<browser>[-retryN]/trace.zip`. Trace mode only. |
| `tracePolicy` | `'on' \| 'retain-on-failure' \| 'retain-on-first-failure' \| 'on-first-retry' \| 'on-all-retries' \| 'retain-on-failure-and-retries'` | `'on'` | Which traces to keep. Pairs with `traceGranularity: 'test'`. Trace mode only. |
| `filmstrip` | `boolean` | `true` | Record a dense, continuous screencast into the trace for frame-by-frame scrubbing in the player. Trace mode only. The polling recorder skips a tick while a command or a per-action capture holds the driver (once the newest frame is three intervals old it polls anyway, so the longest gap is about three intervals plus one screenshot; never during a click, typing or a capture), and keeps each per-action capture's screenshot as a frame, so its polls do not queue in front of the test. |
| `traceResources` | `'styles'` \| `'none'` | `'styles'` | Trace mode only. `'styles'` stores the stylesheets and fonts each archive's pages used, once each by content hash, so the player replays them from the archive rather than the site; `'none'` stores nothing. Images always replay from the site. See the [root README](../../README.md#options) for caps and how the reads are kept out of the network rows. |
| `screenshot` | `'off' \| 'on' \| 'only-on-failure'` | `'off'` | Trace mode + `traceGranularity: 'test'`. Per-test screenshot, attached inline to Allure (`image/png`) via `allure-js-commons` when an Allure runner adapter is active. |
| `video` | `'off' \| TraceRetentionPolicy` | `'off'` | Trace mode + `traceGranularity: 'test'`. Per-test screencast video, retained per the given policy, attached inline to Allure (`video/webm`) via `allure-js-commons` when an Allure runner adapter is active. |
| `emitArtifactsManifest` | `boolean` | auto | Write the `devtools-artifacts-<sessionId>.json` manifest — the generic index reporters/CI consume to discover produced artifacts — next to the trace. Off by default; **auto-enables** when an `allure-js-commons` runtime is active (the same signal the inline Allure attach uses). Set explicitly to force on/off. Ignored in live mode; telemetry mode always writes it. |
| `captureAssertions` | `boolean` | `true` | Capture `node:assert`, jest `expect` and chai assertions (passing and failing) as trace action rows. Set `false` to opt out. |
| `mcp` | `boolean` | `false` | Live mode: let an AI client use the dashboard over MCP, at `http://localhost:<port>/mcp` or through `npx -y -p @wdio/devtools-backend devtools-mcp`, which finds the running dashboard on any port; the run prints both. Needs a loopback `hostname` (`localhost`, `127.0.0.1`, `::1`, `0.0.0.0` or `::`), and only a caller on this machine is answered. |
| `recordOrder` | `boolean` | `false` | Record the order in which each page saw its `fetch`/XHR answers, timers, animation frames and input events, and where each command fell in it (one extra page call per command), kept with a preserved test and in the trace zip (`trace.order`). Replay network in Compare then releases those answers, timers and frames in that order before each command, so a failure caused by their order fails on every replay. |
| `maskInputs` | `boolean` | `true` | Replace the value of password fields with `••••` in the replayed page (DOM anchor, field state, value mutations), and redact what was typed into them, and the values of `Authorization`, `Proxy-Authorization`, `Cookie` and `Set-Cookie` headers, from command rows, network, console and the trace, live and trace mode alike. `false` turns both off. See [Password masking](../../README.md#-password-masking) and [Secret redaction](../../README.md#-secret-redaction). |
| `maskSelectors` | `string[]` | `[]` | Also mask the text and value of every element these CSS selectors match, and everything inside it, in the replayed page. |
| `secrets` | `Array<string \| { env: string }>` | `[]` | Values replaced by `••••` in everything the dashboard and the trace receive, on top of the typed passwords `maskInputs` redacts: command rows, console, network, DOM, sources. `{ env: 'NAME' }` reads the value from that variable at start; a value under 4 characters is ignored with a warning. See [Secret redaction](../../README.md#-secret-redaction). |

`ScreencastOptions`:

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `enabled` | `boolean` | `false` | Enable per-session recording. |
| `captureFormat` | `'jpeg' \| 'png'` | `'jpeg'` | Frame format. Chromium-only. |
| `quality` | `number` | `70` | JPEG quality 0–100. Chromium-only. |
| `maxWidth` | `number` | `1280` | Max frame width pushed over CDP. Chromium-only. |
| `maxHeight` | `number` | `720` | Max frame height pushed over CDP. Chromium-only. |
| `pollIntervalMs` | `number` | `200` | Fallback `takeScreenshot` poll interval for non-Chromium browsers. |

---

## Public API

```javascript
import { DevTools } from '@wdio/selenium-devtools'

DevTools.configure(opts)             // set runtime options (see above)
DevTools.startTest(name, meta?)      // mark a named test boundary (plain Node scripts only)
DevTools.endTest('passed'|'failed'|'skipped'|'pending')
```

---

## Examples

Working smoke tests are included for each supported runner:

| Directory | Runner | Command |
|-----------|--------|---------|
| [`examples/selenium-js/mocha/`](../../examples/selenium-js/mocha) | Mocha | `pnpm --filter @wdio/selenium-devtools example:mocha` |
| [`examples/selenium-js/jest/`](../../examples/selenium-js/jest) | Jest | `pnpm --filter @wdio/selenium-devtools example:jest` |
| [`examples/selenium-js/cucumber/`](../../examples/selenium-js/cucumber) | Cucumber | `pnpm --filter @wdio/selenium-devtools example:cucumber` |

Build the package and its workspace dependencies first, from the repo root:

```bash
pnpm --filter "@wdio/selenium-devtools..." build
pnpm --filter @wdio/selenium-devtools example:mocha
```

---

## Mobile (Appium)

Appium sessions are captured in live and trace mode. A mobile-browser session is captured like a desktop one; a native app gets commands, screenshots and element data from the platform's XML tree, with no DOM: in trace mode each action's element list and accessibility tree are built from the app's page source, read beside its screenshot, which on iOS is most of the capture's cost. This adapter decides from the startup capabilities, so a hybrid app's webview half is captured as if it were still native (only the WebdriverIO service follows context switches).

From the root of a built checkout of this repo (`pnpm install && pnpm build`), try it with `pnpm demo:selenium:mobile`, which drives the Android Clock app; `DEVTOOLS_MOBILE_PLATFORM=ios` runs the iOS spec against Settings, and `DEVTOOLS_MOBILE=web` drives the device's own browser. Prerequisites and the `DEVTOOLS_MOBILE` / `APPIUM_APP` switches are in [`examples/MOBILE.md`](../../examples/MOBILE.md); the full reference is the [Mobile Testing page](https://webdriver.io/docs/devtools/mobile).

### Native app network

A native app has no document and Appium serves no BiDi network events, so by default the Network tab of a native session is empty. The plugin can read the app's traffic from the [appium-interceptor](https://github.com/AppiumTestDistribution/appium-interceptor-plugin) plugin instead, which routes the device through a proxy of its own:

```sh
appium plugin install --source=npm appium-interceptor
appium --use-plugins=appium-interceptor
```

Then ask for the proxy in the capabilities the `Builder` sends:

```js
const driver = await new Builder()
  .usingServer('http://127.0.0.1:4723')
  .withCapabilities({
    platformName: 'Android',
    'appium:automationName': 'UiAutomator2',
    'appium:app': '/path/to/app.apk',
    'appium:intercept': true
  })
  .build()
```

The plugin starts a listener for each driver and reads what the proxy recorded at most every 2 seconds between commands (each read returns the whole history), and always before each test's trace slice is written and before the driver quits, in both live and trace mode. Each request shows its method, URL, status, headers and bodies. The plugin records no timing, so a request is placed at the moment it was first read and shows no duration. Without the plugin a warning is logged and the session runs as usual. This applies to native sessions only; a mobile browser session already captures its network through the page.

Appium 3 only: appium-interceptor 1.0.x declares a peer of `appium@^3.0.1`, so on an Appium 4 server the listener does not start and the warning described above is logged. Stay on Appium 3.x with UiAutomator2 8.x for native network until the plugin supports Appium 4 ([examples/MOBILE.md](https://github.com/webdriverio/devtools/blob/main/examples/MOBILE.md#appium-3-or-appium-4) lists which driver pairs with which Appium).

The plugin supports Android. For HTTPS traffic the app has to trust the certificate the plugin installs on the device, which a release build usually does not (see Android's network security configuration).

## How It Works

The plugin patches `selenium-webdriver`'s `Builder`, `WebDriver`, and `WebElement` prototypes at import time:

- **`Builder.build()`** → after construction, the driver instance is registered with the session capturer and the DevTools backend is started in a detached child process.
- **Every public `WebDriver` / `WebElement` method** → wrapped with command capture (args + result + screenshot + call source).
- **`WebDriver.wait()`** → one row named after what it waited for, with the commands its condition issued nested under it rather than a row per poll. `until.elementLocated` is `waitForElementLocated` (`Element.waitForExist`) on its locator, `until.elementIsVisible` is `waitForElementVisible` (`Element.waitForDisplayed`), and any other condition is `wait` (`Browser.waitForFunction`), labelled with the condition's description. The row appears when the wait starts; a timed-out wait is a failed row carrying the timeout. An element wait's `findElement(s)` polls nest in the live dashboard but are left out of the trace, like every locator lookup. See [Waits](https://webdriver.io/docs/devtools/wdio/trace-mode#waits).
- **`WebDriver.quit()`** → awaited cleanup hook flushes screencast encoding, WebSocket buffer, and final metadata before the original quit runs.

The plugin asks for a BiDi session by setting `webSocketUrl`, and with it `unhandledPromptBehavior: 'ignore'` when your capabilities set none: a BiDi session otherwise dismisses every alert before the test can answer it. An alert the test did not expect fails the command that meets it and is then dismissed, as WebDriver does by default. When BiDi is available (Chrome ≥114), console logs, JavaScript exceptions, and network events stream directly via the Selenium BiDi handlers. Otherwise the plugin falls back to an injected browser-side collector script, so a Safari or Appium session still lists every request, from two sources of the page's own. A `fetch` / `XMLHttpRequest` call goes through the collector's patch and carries its method, headers, status and body. Every other load (the document, scripts, styles, images, fonts) comes from the page's Resource Timing buffer with its timing and size, but no headers or body, and on Safari no status; the Network tab says so on each such row.

The same injected collector also records the page's **DOM mutation stream** and a per-command element / accessibility snapshot, so a trace carries enough to rebuild the live DOM at each step (per-navigation mapping) — that's what powers the player's DOM time-travel and A11y tab rather than a screenshot-only replay.

> The BiDi attach + inspector wiring lives in [`@wdio/devtools-core`'s `bidi.ts`](../core/src/bidi.ts) (`loadSeleniumSubmodule`, `attachBidiHandlers`, `arrayHeadersToObject`) — the same helpers nightwatch-devtools uses when its `bidi: true` opt-in is enabled. This adapter's `bidi.ts` keeps only the selenium-specific Builder-cap helpers (`ensureBidiCapability`, `ensureHeadlessChrome`) and the `buildBidiSinks` wrapper.

### Performance API capture

After every navigation command (`get`, `navigate`, `navigateTo`, etc.), the plugin runs the shared `CAPTURE_PERFORMANCE_SCRIPT` from `@wdio/devtools-core` to read `window.performance.getEntriesByType('navigation' | 'resource')`, cookies, and document info. The result is attached to the command entry in the Actions tab so you see `loadTime` / `domReady` / `responseTime` / resource counts / cookies / document title per navigation. The row's summary shows the load time in milliseconds to two decimals, such as `246.40 ms`; the full-precision timings stay in the row's performance data.

Same script and post-processing (`applyPerformanceData`) used by `@wdio/devtools-service` and `@wdio/nightwatch-devtools` — uniform dashboard fields across all three adapters.

---

## Limitations

- **Safari in live mode must stay the frontmost window.** Safari delivers synthesized mouse input only to its frontmost window and still reports the click as successful, so a click issued while the dashboard or any other window is in front reaches nothing. Before each element click, `sendKeys`, `clear` or `submit` on a Safari session, the plugin switches to the session's own window when it has lost focus (top-level document only, not inside a frame), and on macOS it opens the dashboard behind Safari. Still avoid clicking into other windows, the dashboard included, during a live Safari run. Trace mode opens no window and is not affected.

| Limitation | Detail |
|-----------|--------|
| Cucumber leaf-step rerun | Cucumber's `--name` filter targets scenarios, not individual Gherkin steps. The dashboard's per-step rerun is disabled under Cucumber. |
| Headless mode caveat | `headless: true` injects `--headless=old`; `--headless=new` produces all-black CDP frames. |
| Initial viewport | The dashboard's snapshot iframe falls back to 1280×800 until the first navigation completes and the browser-side collector reports the real viewport. |

## :page_facing_up: License

[MIT](/LICENSE)
