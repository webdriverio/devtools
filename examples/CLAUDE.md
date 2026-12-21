# examples — design notes and known debt

Per-framework demo projects under `examples/`: the desktop and mobile runs they drive, and the Chrome and Appium setup those runs depend on.

## Rules

- **No package pins a browser driver.** A pinned `chromedriver` on `PATH` (pnpm puts `node_modules/.bin` there) wins over Selenium Manager's resolution and fails on a major mismatch.
- **The iOS simulator is chosen by udid; an unmatched `IOS_DEVICE_NAME` is refused.** A missing name makes XCUITest create and boot a device every run. The refusal and booted-simulator preflight are local-only, so `IOS_UDID` and a non-local `APPIUM_HOST` bypass them. Prerequisites are in `examples/MOBILE.md`.

## Default modes

- WDIO cucumber and mocha (`examples/wdio/cucumber/wdio.conf.ts`, `examples/wdio/mocha/wdio.conf.ts`): live. `DEVTOOLS_MODE=trace` or `telemetry` selects that mode.
- WDIO multiremote (`examples/wdio/mocha/wdio.multiremote.conf.ts`, `pnpm demo:wdio:multiremote`): two headless Chrome instances, `shopper` and `admin`. It reuses the mocha config's service block, so it is live by default and `DEVTOOLS_MODE=trace` or `telemetry` selects that mode.
- Nightwatch (`examples/nightwatch/nightwatch.conf.cjs`): trace. `DEVTOOLS_MODE=live` or `telemetry` selects that mode.
- Selenium cucumber (`examples/selenium-js/cucumber/features/support/setup.js`): live; `DEVTOOLS_MODE=trace` or `telemetry` selects that mode. The mocha example (`examples/selenium-js/mocha/example.js`) traces by default; `DEVTOOLS_MODE=live` or `telemetry` selects that mode. The package default is live (`packages/selenium-devtools/src/index.ts`).
- pytest (`examples/selenium-py/pytest/conftest.py`): traces only with `DEVTOOLS_MODE=trace`.

## Measuring

The scripts behind the published performance figures, so each can be run again. Results go to a `measure/results/` folder beside each script, which git ignores.

- **Live dashboard timings** (`examples/wdio/measure/measure-live.mjs`): `pnpm measure:live <label> examples/wdio mocha/wdio.conf.ts` starts the run, listens on the dashboard's own WebSocket and, when the run ends, prints launch to first row, launcher hook to first worker, and for each rerun the click to first command, click to result and the `url` page load. A label starting with `before` or `after` is compared with the figures recorded in #670 and #673.
- **Clean start** (`examples/wdio/measure/reset.sh`, zsh): `pnpm measure:reset` stops browsers and drivers an earlier run left, clears the TypeScript transpile cache and checks port 3000 is free. Run it before every measured launch, or a leftover browser competes for the machine and a warm transpile cache hides the cold start. It leaves the user's own Chrome alone; `--dry-run` only lists what it would stop.
- **Memory over a long run** (`examples/selenium-js/measure/memory.spec.js`): `MEM_LABEL=<label> MEM_TESTS=40 MEM_GRANULARITY=test pnpm --filter @wdio/selenium-devtools measure:memory` repeats page-changing actions for 10 minutes and samples the process's memory every 10 s after a forced collection; the file's header lists every option. Run it from the checkout being measured: the adapter resolves from the spec's own checkout. It runs without mocha's `--exit`, which would end the process before a session trace finishes writing. Check the run captured (trace folders written, or `MEM_DRIVER_LOG=on` and screenshots in ChromeDriver's log) before comparing it.

Both drive the-internet.herokuapp.com, whose speed varies by the minute: compare runs taken close together, and more than one per side.

## Known debt

- **Chrome drops all synthesized input after a breached credential is submitted.** Once a test submits a `(username, password)` pair found in Chrome's breach corpus, Chrome queries `passwordsleakcheck-pa.googleapis.com` and ~0.3-0.9 s later stops delivering all WebDriver mouse and keyboard input to that tab. chromedriver still returns 200. Triggered by the demo credential `tomsmith` / `SuperSecretPassword!`; a changed username or a random password does not trigger it.
  - Fix: pass `--host-resolver-rules=MAP passwordsleakcheck-pa.googleapis.com 127.0.0.1`. The examples that submit the credential (WDIO, Nightwatch, both Python) carry it. `--guest` also works; disabling the password manager via `prefs` does not, and WebdriverIO rejects `--incognito`. If a session is stuck, navigate away and back or open a new tab.
  - Don't pin `browserVersion` as a fix: this is not a version regression. It fires on Chrome 149-152, headless and headed, once per profile.
- **Nightwatch BDD example assertions are not Safari-proof.** 4 of 7 fail on Safari.
