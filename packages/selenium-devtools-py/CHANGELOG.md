# selenium-devtools-py

Assembled at release from the fragments in `changes/` — see that directory's
README. Changesets generates the npm packages' changelogs from the pnpm
workspace, which this package is not a member of, so it has its own mechanism
of the same shape.

## 0.5.0 — 2026-12-04

- The generated wire types include the optional `attempt` field the shared contract now carries on a command row, naming the attempt of a retried test the row belongs to. The Python adapter does not set it.

- On a native app, trace mode now records the element list and accessibility tree for each action that takes a capture, as the JavaScript adapters do, so the trace's A11y tab and element locators are filled where before the action carried a screenshot alone. The adapter reads the app's page source once per capture, without a command row of its own, and the backend turns it into the tree when it writes the trace; this needs a backend from the same release. `DEVTOOLS_A11Y=0` (or `a11y=False`) turns the read off. On XCUITest the page-source read costs about 0.75 to 1.2 s per capture, and on UiAutomator2 about 0.1 to 0.5 s; `DEVTOOLS_CAPTURE_TIMING=1` reports it as the `pageSource` probe. Secret redaction now also covers a secret's XML-escaped form (`token&1234` as `token&amp;1234`), which is how the page source carries it, so a listed secret or a typed password in an attribute is replaced before the source is sent.

- Pin the backend a `pip install` user runs to 2.3.0.

- On Chrome 156 and 157, outside Appium, the BiDi preload registration and the console and network subscriptions give up after 10 s instead of selenium's 30 s, and the session falls back as it does when BiDi is unavailable: the page collector is injected per document, and console and network come from the page. Those versions never answer a WebDriver BiDi command for a tab opened by `window.open()` (crbug 571161446, fixed in Chrome 158.0.8106.0); the first such timeout in a session logs a warning naming the bug. A registration that answers after its ceiling is removed again and registers no handler. Every other browser, and every Appium session, behaves as before. Popup flows need Chrome 155 or 158+ for full capture while the bug is live.

- Trace mode takes a command's screenshot only when the command can change the page, as the JavaScript adapters do. A read, wait or lookup, such as `find_element`, `.text`, `is_displayed()`, `is_enabled()`, `current_url`, `title` or `get_attribute`, takes no screenshot, and its row shows the capture of the last command that took one; before, it skipped only the element-tree read and still took a screenshot. Each test's first command with a row in the trace is still captured, and a test whose last capture is followed by reads takes one more capture at its end. That end-of-test capture now also runs on a native app, at the cost of one more screenshot per test that ends on reads. Appium's `is_displayed()` (`isElementDisplayed`) and the Appium context, activity, keyboard, lock and app-state reads are now known reads as well. Live mode still takes a screenshot for every command row. On a native app or a browser without a pushed screencast, where the filmstrip is built from these screenshots, a command that takes no capture still takes a screenshot for the filmstrip alone: every command a `WebDriverWait` issues that returns (a poll that raises takes none, as before), and any other read once 200 ms have passed since the last frame. The end-of-test capture is added to the filmstrip as well, so it ends on the state the test ended on.

- Typed passwords and credentials are now redacted by default: before an element's `send_keys` runs, the adapter reads the element's `type` property (capped at 2 s) and, for a password field, replaces the typed value with `••••` in that row and every frame sent after it, and so in the trace archive the backend builds from them. The values of `Authorization`, `Proxy-Authorization`, `Cookie` and `Set-Cookie` in every network row are replaced too, as are cookie values a navigation row records and the `value` of every cookie a command returns. All of it follows `mask_inputs` (`--devtools-no-mask-inputs`, `DEVTOOLS_MASK_INPUTS=0` turn it off). New `secrets` setting for any other value, redacted from the start of the run: `enable(secrets=["...", {"env": "LOGIN_PASSWORD"}])`, `--devtools-secret VALUE`, `--devtools-secret-env NAME`, the `devtools_secret_envs` ini key or `DEVTOOLS_SECRET_ENVS=NAME1,NAME2`. Matching covers JSON-escaped, URL-encoded and form-encoded forms, and a `send_keys` row with special keys such as `Keys.SHIFT` between the parts of the value. After one field-type read times out, that session reads no more. A value shorter than 4 characters, or an unset variable, is skipped, and one warning gives the count of skipped entries. A `--devtools-secret` value is dropped from the Run-all and rerun commands sent to the dashboard, so a dashboard rerun does not redact it; `--devtools-secret-env` is inherited by reruns. Screenshots are not redacted.

- List each hop of a redirect chain as a network row of its own. A form submit that the server answers with a redirect now shows its `POST` with the 3xx status, then the page the browser loaded next, each with its own timing; before, the chain was one row showing only the page it landed on.

- The payload types follow the dashboard contract's new optional `hook` field on a test row, which marks a row that stands for a failed Cucumber hook. The adapter sends no such rows; this keeps its generated types in step with the shared contract.

- A value typed with `send_keys` is now redacted when the adapter could not check whether its field is a password field: the field-type read failed or timed out, or the session's reads stopped after an earlier timeout. Previously the value was left as typed and the password could reach the dashboard and the trace. One warning that names no value is logged.

## 0.4.0 — 2026-11-10

- Setting `DEVTOOLS_CAPTURE_TIMING=1` on a trace-mode run times the screenshot and the two page reads taken for every command. When the trace is exported, the run prints the same per-probe table the JS adapters print, and appends the raw records to `capture-timing-<pid>.ndjson` beside the trace. Nothing is captured differently.

- The generated wire types carry `CommandLog.callId`, the field the trace player reads to link to an action. The adapter does not send it; a trace's actions get their ids when the zip is written.

- Password fields are masked in the replayed page by default: the recorded DOM replaces the value of every `<input type="password">` with `••••`, keystroke by keystroke, while the `send_keys` row keeps the real text. `enable(mask_selectors=[...])`, `--devtools-mask-selector` or `DEVTOOLS_MASK_SELECTORS` masks the text and value of more elements; `enable(mask_inputs=False)`, `--devtools-no-mask-inputs` or `DEVTOOLS_MASK_INPUTS=0` turns the password masking off. Command rows, screenshots, console lines and request bodies are not masked.

- Trace mode reads each page's element tree after every command except known reads, waits and lookups, instead of only after a fixed list of page-changing commands, so a script run through the driver or an `actions` chain shows the page it changed. When reads follow a test's last capture, the test's end takes one more capture, stamped at that last capture and superseding it; the capture adds no command row. Reads and waits keep their own rows and show the tree from the last capture before them. Every command that returns still takes its screenshot, so a read saves only its element-tree read.

- Pin the backend a `pip install` user runs to 2.2.0.

- Trace mode stores the stylesheets and fonts the page used, so the player replays them from the archive instead of the site under test; images still load from the site. On by default; `trace_resources="none"` (or `--devtools-trace-resources none`, ini `devtools_trace_resources`, `DEVTOOLS_TRACE_RESOURCES=none`) stores nothing. The page collector reads each one back from the browser's HTTP cache, and the archive leaves those reads out of its network rows. Live mode is unchanged. Needs a backend that serves the `collectorDrainResources` page script; an older one stores nothing.

## 0.3.0 — 2026-10-30

- An assertion row now names the element its value was read from, so the dashboard boxes that element when the row is selected: `assert heading.text == "Secure Area"` carries the locator `heading` was found by. This works for values read with `.text`, `get_attribute`, `is_displayed` and the other element reads, in pytest runs and in plain scripts. A value read from the page itself, such as `driver.title` or `driver.current_url`, names no element, even when an element's text reads the same.

- An assertion row only names an element read in the same pytest test. An assertion in a later test no longer boxes an element an earlier test read the same value from.

- Behaviour now matches the JavaScript adapters in four places. An assertion comparing a read value with an equal number of the other numeric type, such as `assert count == 3.0` after an element read returned `3`, now names that element. Command row ids now start at the process's base id rather than one past it. Two waits started from one helper with different anonymous conditions, such as two `lambda`s, are now told apart when one outer wait's polls switch between them, so their polls no longer fold into one row. A navigation whose page reports no resources or document info leaves those fields absent instead of reporting an empty list, a count of 0 and an empty document.

  A navigation row's summary shows its load time in milliseconds to two decimals, such as `246.40 ms`, as the JavaScript adapters do.

- The generated wire types carry `CommandLog.parentId`, the id of the row whose execution issued a row, which the dashboard nests under that row.

- Node.js 22.23.4, 24.22.1, 26.12.1 or a later release of these lines is required on the PATH, where 22.19 was enough before. These are the first releases with the updated CA store for the eMudhra intermediate CA compromise, and the backend now requires them. With a Node release below the floor of its line, for example 22.22 or 24.21, which worked before, `enable()` now logs a warning (`could not start dashboard (...); continuing without capture`) that names the version it found and the versions it needs, then returns `None`, and the run continues without capture; `selenium-devtools install-backend` prints that error and exits with code 1 when it installs (no backend on disk yet, or `--force`); with the backend already on disk it does not check Node and still succeeds. The odd lines (23, 25) behave the same. Update Node on the PATH, or attach to a backend someone else runs via `DEVTOOLS_PORT`, which still needs no local Node.

- Pin the backend a `pip install` user runs to 2.1.0.

- The scripts that inject and drain the DOM collector and read a navigation's timings are now fetched from the backend once per run, so they are the same scripts the JS adapters run rather than copies kept in this package. A backend too old to serve them logs a warning and the run continues with DOM replay and navigation timings off.

- An explicit `devtools_trace = false` now outranks a trace policy or granularity
  that only implies trace mode at the same level or below, with the command line
  (flags and `-o`) above the ini file. `pytest -o devtools_trace=false` therefore
  gets a live dashboard from a project whose ini commits a policy, and the run
  logs one warning naming the setting it left with nothing to do. A policy or
  granularity left that way no longer opts the run in on its own.

- Every `WebDriverWait(...).until(...)` and `until_not(...)` is now one row in the Actions list, passing or not, and the commands its condition issued are nested under it, collapsed until you open the row (it opens on its own when the wait timed out). The row appears as soon as the wait starts and is updated when it ends, carrying what the wait returned as its result, or the `TimeoutException` when it timed out. A wait on `EC.presence_of_element_located(locator)` is named `waitForElementLocated` and one on `EC.visibility_of_element_located(locator)` `waitForElementVisible`, each on the same selector as the element rows its polls make, so the trace player shows them as the element waits they are; any other condition is a `wait` row named after the condition, `until_not` with a `not ` prefix. Before, a passing wait had no row of its own, and a timed-out one replaced the row of its last poll.

- A `WebDriverWait(...).until(...)` or `until_not(...)` that times out now shows as a failed `wait` row in the Actions list and the Errors tab, named after its condition (for example `presence_of_element_located(('css selector', '#missing'))`), at the line that called it and carrying the `TimeoutException`. Before, the test failed with nothing red in the dashboard and the timeout only in the console. The commands a wait repeats on every poll now fold into one row per call instead of listing a row per poll. Rows from different processes reporting into one dashboard (pytest-xdist workers, or a test rerun from the dashboard) no longer share ids, so a folded wait or a navigation's timings can no longer replace another process's row.

## 0.2.0 — 2026-10-22

- Fix network requests occasionally staying pending in the Network tab when BiDi is capturing them. Selenium delivers each BiDi event on a thread of its own, so a request's response could be sent to the dashboard before the request itself, and the request's pending row then replaced the completed one. A request's events are now sent in order, and a response that arrives before its request is held until the request has been listed. The teardown network summary also counts responses whose request was never seen, and separately counts responses dropped because too many were waiting for their request at once.

- A failed command's row now carries the browser's own error message, as the JavaScript adapters send it. It used to carry the exception's string form, so the dashboard's Errors tab showed `Message: ` before the text and the driver's stacktrace after it.

- Frames now leave out an optional field instead of sending it as null:
  `callSource` on commands and tests, `url` on session metadata, `status` and
  `endTime` on a network request still in flight, and `state` on an unfinished
  suite. A native session's viewport now carries `offsetLeft: 0`, `offsetTop: 0`
  and `scale: 1`, as the JavaScript adapters send it. The payload types in
  `selenium_devtools.types` are now generated from the dashboard's own schema;
  `ElementScripts` is renamed to `ElementScriptsResponse`.

- Capture a native app's network requests on Appium, through the [appium-interceptor](https://github.com/AppiumTestDistribution/appium-interceptor-plugin) plugin. A native app has no document and Appium serves no BiDi network events, so the Network tab of a native session was always empty. When Appium runs with `--use-plugins=appium-interceptor` and the session sets `appium:intercept: True`, the adapter starts a listener on the plugin's proxy and lists what it recorded after every command, when each test reports its outcome, and when the driver quits. Each request carries its method, URL, status, headers and bodies; the plugin records no timing, so a request is placed when it was first read. Without the plugin the adapter logs a warning and the session runs as usual. The plugin supports Android.

- Capture network requests on sessions without WebDriver BiDi: Safari, and every session Appium serves. Network capture subscribed through BiDi alone, so those sessions showed an empty Network tab. The page collector the adapter already injects for DOM replay now supplies the tab instead: its `fetch` / `XMLHttpRequest` patch, with headers, status and bodies for the calls the page makes, and the document's Resource Timing buffer, with every load the browser made and its timing and size. Resource Timing exposes no headers or bodies, and on Safari no status; the dashboard names that limit on each such request rather than showing it as failed. When BiDi is serving the session, the page's entries are withheld so each request is listed once. Serving means delivering: Appium's BiDi shim accepts the subscription and then sends no event, so the page's entries are withheld only once a BiDi request event has actually arrived.

  A request the browser gives up on (a blocked beacon, a refused connection) is closed as a failure with the browser's own reason, where it used to stay pending for the rest of the session.

  A session whose `webSocketUrl` capability is not a socket address (safaridriver echoes the requested `true` back) is no longer treated as BiDi-capable; previously selenium's own connection thread crashed on it.

- Node.js 22.19 or newer is required on the PATH, where 18 was enough before: the backend this package launches now needs it, and `enable()` checks the minor as well as the major so a Node 22.0 reports what to upgrade instead of failing later. Node 18 and 20 are past end of life. Attaching to a backend someone else runs, via `DEVTOOLS_PORT`, still needs no local Node.

- Pin the backend a `pip install` user runs to 1.11.2.

- Pin the backend a `pip install` user runs to 2.0.0.

- The generated wire types include the payload the dashboard now receives when a run ends: whether it was stopped, when, and why, for a run that exited before it reported anything.

## 0.1.0

First release.

Python Selenium adapter for the WebdriverIO DevTools dashboard, feeding the same
backend and UI as the JavaScript adapters over the language-neutral
`{scope, data}` WebSocket contract.

- **Live mode** — command capture and the test tree, browser console and network
  over BiDi, assertion rows, per-command screenshots and selectors, DOM replay,
  and a pushed CDP screencast.
- **Trace mode** — the same portable `trace.zip` the JavaScript adapters write,
  with action snapshots, sources and a transcript. Built by the backend on the
  adapter's behalf, since this package ships no Node.
- **Run controls** — Run, Rerun, Run-all and Preserve & Rerun, with reruns
  selected by pytest nodeid and spawned in pytest's own rootdir.
- **pytest plugin** — auto-discovered, opt-in per run (`--devtools`,
  `--devtools-trace`), per project (`[tool.pytest.ini_options]`) or per shell
  (`DEVTOOLS_ENABLE`). Installing it never changes how an existing suite behaves.
- **`selenium-devtools install-backend`** — puts the Node backend on disk once,
  so a run starts a server it already has. Without it a run still works: the
  backend is fetched with `npx` on first use, at a registry round trip per run.
  Where that fetch fails — a proxy withholding a newly published version, say —
  the adapter warns as the run starts and your tests then run *without capture*,
  passing but empty, which is a worse thing to discover than an install command
  that failed and said why.
- Ships `py.typed`, so the annotations already on the public API reach a
  consumer's type checker instead of resolving to `Any`.
- Requires Python 3.10+, `selenium>=4.44`, and Node.js 18+ on PATH for the
  backend.

Known gaps against the JavaScript adapters are listed under Roadmap in the
README.
