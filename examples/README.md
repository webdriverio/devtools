# Examples

Demo projects used to verify capture by hand. Type-checks and unit tests verify
code correctness; these verify that a feature actually works, which is what a UI
or runtime change has to be judged on.

One directory per adapter, and inside it one per test runner, named for the
runner; `race-site/` is the local site the race example drives. A runner
directory holds its own config and its specs — `features/` inside a Cucumber
directory is Cucumber's convention, not ours.

```
examples/
├── wdio/          mocha/  cucumber/  parallel/  mobile/  pageobjects/
├── nightwatch/    bdd/    cucumber/  parallel/  mobile/
├── selenium-js/   mocha/  jest/  cucumber/  parallel/  mobile/
├── selenium-py/   scripts/  pytest/  parallel/  race/
└── race-site/     server.mjs  public/
```

## Running them

Every per-adapter example drives the same login flow against the same site, so a
trace from one is comparable with a trace from another; the replay and race demos
each drive a site of their own.

| Command                      | What it runs                                                     |
| ---------------------------- | ---------------------------------------------------------------- |
| `pnpm demo:wdio`             | WebdriverIO + Cucumber                                           |
| `pnpm demo:wdio:mocha`       | WebdriverIO + Mocha                                              |
| `pnpm demo:wdio:retry`       | WebdriverIO + Mocha, with a flaky test for retry-aware retention |
| `pnpm demo:wdio:replay`      | WebdriverIO + Mocha, live, with a test that flakes on its server's data, for network replay |
| `pnpm demo:wdio:race`        | WebdriverIO + Mocha, live, with a test that flakes on the order of its page's events, against a local racy site |
| `pnpm demo:nightwatch`       | Nightwatch, BDD interface                                        |
| `pnpm demo:nightwatch:retry` | The same, with `--retries 1`                                     |
| `pnpm demo:nightwatch:race`  | Nightwatch, live, the order test against the racy site           |
| `pnpm demo:selenium`         | Selenium + Cucumber                                              |
| `pnpm demo:selenium:race`    | Selenium + Mocha, live, the order test against the racy site     |
| `pnpm demo:wdio:retention`   | WebdriverIO + Cucumber, a passing and a failing spec under a retention policy |
| `pnpm demo:python`           | Python, plain script                                             |
| `pnpm demo:python:login`     | Python, plain script (login flow)                                |
| `pnpm demo:python:pytest`    | Python + pytest; under `DEVTOOLS_MODE=trace`, one archive per failing test |
| `pnpm demo:python:race`      | Python + pytest, live, the race example's test against the same racy site |
| `pnpm demo:wdio:parallel`    | WebdriverIO + Mocha, live, three spec files in three browsers at once, on one dashboard |
| `pnpm demo:nightwatch:parallel` | Nightwatch with `test_workers`, live, the same                |
| `pnpm demo:selenium:parallel` | Selenium + Mocha `--parallel`, live, the same                   |
| `pnpm demo:python:parallel`  | Python + `pytest -n 3`, live, the same tests in one file; needs `pytest-xdist` |
| `pnpm demo:wdio:mobile`      | WebdriverIO against Appium                                       |
| `pnpm demo:nightwatch:mobile` | Nightwatch against Appium                                       |
| `pnpm demo:selenium:mobile`  | Selenium against Appium                                          |
| `pnpm demo:python:mobile`    | Python against Appium                                            |

`pnpm --filter @wdio/selenium-devtools example:mocha`, `example:mocha:allure` (the Allure variant), `example:jest` or `example:cucumber` runs one Selenium runner directly.

`demo:wdio`, `demo:wdio:mocha`, the four `:parallel` demos, `demo:selenium`, `demo:python`, `demo:python:login` and `demo:python:pytest` default to live. `demo:nightwatch`, `demo:nightwatch:retry`, the `:mobile` demos, `demo:wdio:native` and the Selenium `example:mocha` and `example:mocha:allure` default to trace; `demo:wdio:retry`, `demo:wdio:retention` and `example:jest` always trace. `demo:wdio:replay` and the four `:race` demos (`demo:wdio:race`, `demo:selenium:race`, `demo:nightwatch:race`, `demo:python:race`) always run live. The JavaScript demos read `DEVTOOLS_MODE=live`, `trace` or `telemetry`; pytest reads only `trace` (Selenium for Python has no telemetry mode), `demo:python:mobile` only `live`, and `demo:python` and `demo:python:login` not at all.
Selenium for Python does not read it, so the pytest example's `conftest.py`
translates it into the plugin's own options.
`DEVTOOLS_TRACE_GRANULARITY` and `DEVTOOLS_TRACE_POLICY` walk the rest of the
ladder, so each runner needs only one config.

The demo password is redacted on its own once a test types it into the
password field. `DEVTOOLS_EXAMPLE_SECRET='SuperSecretPassword!'` also lists it
in `secrets` for the WebdriverIO mocha, Nightwatch and Selenium Cucumber
examples, which redacts it from the start of the run, including the login page
text and the test source a live dashboard receives before the typing. The
Selenium for Python reads the same variable through its own setting:
`DEVTOOLS_SECRET_ENVS=DEVTOOLS_EXAMPLE_SECRET`.

## Local fixture site

`pnpm smoke:fixtures` serves a copy of the-internet's login flow (`/`, `/login`,
`/secure`, `/logout`, same selectors, titles and flash texts) on
`http://127.0.0.1:4567`. `DEVTOOLS_EXAMPLE_BASE_URL` points an example at it
instead of the public site:

```
pnpm smoke:fixtures &
DEVTOOLS_EXAMPLE_BASE_URL=http://127.0.0.1:4567 DEVTOOLS_MODE=trace pnpm demo:wdio:mocha
```

Every desktop login example reads it (WebdriverIO, Nightwatch and Selenium in
each runner, and both Python login cases; a trailing slash is ignored). Unset,
they drive the public site as before. `web_form.py` drives selenium.dev's form
page instead and the mobile examples read `DEVTOOLS_MOBILE_URL`. CI's `examples-smoke` job runs one
of each, plus the WebdriverIO Cucumber one, in trace mode against the fixture and checks the zips with
`pnpm smoke:assert`; the expected rows per test live in
`packages/conformance/smoke/expectations/`, so a change to one of those
examples' steps updates its expectation file too.

## Mobile

Every adapter has a `mobile/` example, and all four build the same capability
bag, so a difference in the dashboard between two of them is a difference in the
adapter rather than in the test. They drive the **Clock app**, which ships with every Android system image, so
they run without an `.apk` or credentials;
`APPIUM_APP` points one at a real app, and `DEVTOOLS_MOBILE=web` drives the
device's own browser instead — Chrome on Android, Safari on iOS. Worth running
too, because a mobile browser session has a document and must keep every
page-side call a native one skips.

Each checks the toolchain before opening a session, through the shared
[`mobile-preflight.cjs`](./mobile-preflight.cjs), because none of the four
frameworks reports a missing Appium in a way that names the cause.

`DEVTOOLS_MOBILE_PLATFORM=ios` runs the iOS spec instead, in every adapter. iOS
drives **Settings**, because the simulator ships no Clock app at all, and lives
in its own spec rather than a branch: the two platforms share no selectors.

```
examples/wdio/mobile/specs/android|ios/
examples/nightwatch/mobile/android|ios/
examples/selenium-js/mobile/android|ios/
examples/selenium-py/mobile/android|ios/
```

The simulator is chosen by **udid**, defaulting to whichever is already booted.
Naming one that does not exist does not fail — the XCUITest driver creates and
boots it, every run — so `IOS_DEVICE_NAME` only picks among booted devices and
an unmatched name is refused rather than passed through. That is local policy:
`IOS_UDID` names a device outright (a real one has no `simctl` entry to match),
and against a remote Appium a name is passed straight through.

[MOBILE.md](./MOBILE.md) has the prerequisites and the switches.

## Replaying a flaky test's network

`pnpm demo:wdio:replay` opens the dashboard on one test against
[randomuser.me](https://randomuser.me/), whose profile card loads a random
user with an XHR. The test expects that user's password to have at least six
characters, which about a quarter of the users fail, so the test fails about
one run in four on the data the server sends.

1. Rerun the test from the dashboard until it fails.
2. Preserve & Rerun it. The rerun is answered from the failed attempt's
   recorded responses, so it gets the same user and fails again.
3. In the Compare tab, Replay network reruns it against those responses as
   often as needed (it fails every time), and Rerun live reruns it against the
   server (it mostly passes). Compare's network section shows the `api/`
   response that differed between the failed attempt and a passing live rerun.

Failing only when replayed means the recorded data caused it. The other
readings: failing only live, it was not the data; passing both ways, a timing
race; failing both ways, the test or app is broken.

## A test that flakes on the order of events

`pnpm demo:wdio:race`, `pnpm demo:selenium:race` and `pnpm demo:nightwatch:race`
start a local racy site (`race-site/`, port 4570, or `RACE_PORT`) and open the
dashboard on one test against it. The page fetches
`/user` and `/settings`, which the site answers after a random 0 to 300 ms each,
and it has two bugs that only show in some orders:

- the greeting is drawn when `/settings` answers and assumes `/user` already
  has, so it reads "Hello undefined" when `/user` answers second;
- the Continue button is enabled by a timer, not by the data it needs, so
  clicked before `/user` answers it shows "Welcome, undefined".

The responses never change, only their order, so this is a timing flake: on
one machine, without devtools, 24 of 40 runs failed (12 on the greeting alone,
11 on both, 1 on the welcome alone). The four race demos turn on the
recorded order (`recordOrder`, or `devtools_record_order` in pytest), so
Replay network repeats the order a preserved run saw: each answer, timer and
click is released in its recorded place, and a run that failed fails on every
replay. The site is
modelled on the racy page of AutomatedTester's order-based replay prototype.

## Per-adapter notes

**`wdio/`** — `mocha/` carries the spec variants (`specs/`, `retry/` for the
flaky test, `replay/` for the network-replay test and `race/` for the order
test), each with its own `wdio.*.conf.ts`. `parallel/` runs three spec files
at once. `cucumber/` carries the feature
files. `pageobjects/` is shared by both, which is why it sits beside them rather
than inside either.

**`nightwatch/`** — `bdd/` uses Nightwatch's `describe/it` interface, `cucumber/`
its Cucumber runner, `parallel/` one spec file per test worker
(`nightwatch.parallel.conf.cjs`), and `race/` the order test (`nightwatch.race.conf.cjs`). The two interfaces capture differently: Cucumber exposes
per-scenario hooks, BDD `describe/it` does not, so per-test trace slicing
degrades to session scope there.

**`selenium-js/`** — one directory per JS runner, plus `race/` for the order
test and `parallel/` for one spec file per worker (both Mocha). The adapter is required via `--require @wdio/selenium-devtools`,
so each runner's own config is all that differs.

**`selenium-py/`** — `scripts/` holds the plain-script cases, which have no test
runner at all and produce a single synthetic suite; `pytest/` holds the pytest
case, where each test is a real node in the tree; `parallel/` holds the tests for
pytest-xdist's workers; `race/` holds the order
test, which starts the racy site itself and records the page's event order.

## Output

Runs write `test-results/` next to the example, and trace archives as
`trace-*.zip`. Both are ignored, and both are safe to delete — every one of them
is regenerated by the next run.
