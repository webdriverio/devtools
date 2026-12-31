# @wdio/devtools-service

## 11.5.0

### Minor Changes

- efe185b: Let an AI use the live dashboard with `mcp: true` in the devtools options. In live mode the dashboard then answers MCP: an AI client sees the run so far and each test's actions, errors, console, network, page and source, and can Rerun, Run All, Preserve & Rerun with network replay, Compare and Stop, as the dashboard's buttons do. Add it to the AI client once with `npx -y -p @wdio/devtools-backend devtools-mcp` (`claude mcp add wdio-devtools -- npx -y -p @wdio/devtools-backend devtools-mcp` in Claude Code), which finds the running dashboard on whatever port it took through a record the dashboard keeps under `~/.wdio-devtools/live`; a client configured by URL uses `http://localhost:<port>/mcp`. The run prints both. With several dashboards running, no tool answers from any until you pick one: the AI lists each with its port, framework, project folder, start time and first tests, and `live_select` answers from the one you chose until you ask to switch. The AI never connects as a dashboard, so it neither starts nor ends the run, and a page in the browser cannot call the tools.
- 1a17a5e: New `otel` option pushes the run's artifacts manifests to an OpenTelemetry collector when the run ends, through the optional peer `@wdio/opentelemetry`, with `artifactBaseUrl` and `traceZips`. It applies in trace and telemetry modes, is ignored with a warning in live mode, and forces the artifacts manifest. A missing package, a failed push or a push still running after `pushTimeoutMs` (30 s by default) logs a warning and never changes the run's exit code. The option needs `@wdio/opentelemetry` 1.0.0 or later (peer `>=1.0.0 <2`).

### Patch Changes

- 437738e: A click that opens another page no longer prints `Failed to capture trace: … Cannot find context with specified id` as an error. The page was replaced while DevTools read it, and the next read gets the new page.
- 917491a: The page's accessibility tree no longer gives an input whose `type` is named like a built-in object property, such as `__proto__`, a role it does not have: it is a textbox, as any other unknown type is. The tree used to show it as `[object Object]`.
- bbefafe: Make screencast videos with ffmpeg 9, which removed the `-vsync` option the encoder passed. When ffmpeg is installed but fails, the warning now gives ffmpeg's own error instead of saying the binary is missing.
- 144446f: The build empties `dist` before it starts, so a chunk left by an earlier build no longer ships in the published package.
- e5aeb8b: Warns about a manifest skipped because a newer devtools wrote it, and still pushes the others.
- 9d2367e: List the response headers and the type of a `fetch` whose body the page never reads. Some Chrome versions report no end for such a request, and its row then carried the status alone.
- Updated dependencies [bf2e9f8]
- Updated dependencies [efe185b]
- Updated dependencies [9345d3e]
- Updated dependencies [0798fb0]
- Updated dependencies [f88ad6b]
- Updated dependencies [e5aeb8b]
- Updated dependencies [6c2e322]
- Updated dependencies [1a17a5e]
- Updated dependencies [917491a]
- Updated dependencies [0144ebf]
  - @wdio/devtools-backend@2.5.0
  - @wdio/opentelemetry@1.0.0
  - @wdio/elements@1.3.2

## 11.4.1

### Patch Changes

- d23d56c: Trace mode with `traceGranularity: 'test'` or `'spec'` now frees what each written trace captured instead of keeping it until the session ends. A long run used to grow memory with every action, by about 115 KB per action on a simple page, until the process ran out of memory; it now holds about two traces' worth. `traceGranularity: 'session'` still holds the whole session until it ends.
- b2021ef: Keep the live dashboard updating through a long run on a mobile device. The test tree the service sends on every test event carried WebdriverIO's log of each test's commands, a full-screen screenshot after every native action among them, so it grew with the run until the dashboard server refused it and the dashboard stopped at the first test. The tree now leaves that log out.
- f728679: A test run's connection to the DevTools backend is retried when an attempt fails before it ever opened: up to four more attempts, 250 ms apart. Before, one refused attempt lost the whole run's capture in live mode, and the Selenium adapter then waited its full 12 seconds for a dashboard signal that could never arrive. Messages the run publishes while a retry is pending are held and sent once it connects.

  The error logged when connecting fails now names the cause, for example `connect ECONNREFUSED ::1:3000; connect ECONNREFUSED 127.0.0.1:3000`, where it used to end in an empty message.

- Updated dependencies [28a038b]
- Updated dependencies [7bc8df8]
  - @wdio/devtools-backend@2.4.1

## 11.4.0

### Minor Changes

- 18285f3: Replay network now replays in the recorded order when the preserved run recorded it (`recordOrder: true`). Each `fetch` / XHR answer, timer and animation frame is held, then released one at a time in the order the failed run's page saw it, before the test command that came after it; the page's clock moves only to each released event's recorded time and `Math.random` is seeded, so a failure caused by the order its page saw things in fails on every replay. What the replay cannot follow is skipped and logged. The backend serves the order with the recorded responses, and Compare names the order in its reading after such a replay. The Python adapter still replays the responses without their order.
- 31c4697: With WebDriver BiDi attached, a page load or form submit's row in the Network tab and the trace now carries the HTML the browser was answered with. BiDi's network events never include a body, so each adapter registers a BiDi data collector when it attaches (and again after `reloadSession` in WebdriverIO) and reads each page's response from the browser with `network.getData`, up to 10 MiB per page. Only HTML pages served as UTF-8 are read: a redirect the browser followed, a PDF opened directly, a script, a stylesheet and an image are listed as before. A browser without data collectors (WebdriverIO before 10, or a driver that does not offer them) lists page loads without their HTML, as before. A page whose HTML cannot be read, because the browser refuses the read or does not answer within 5 s, keeps its row without the HTML, and the first such page in a session logs why.
- d23315c: With `recordOrder` on, a trace zip now carries the recorded page order as `trace.order` (one event per line), and each action placed in that order carries `pageSeq` on its `before` event, so a trace can later be replayed in the order it was recorded. Per-test and per-spec traces carry the events of their own window. The trace reader reads both back. Without `recordOrder`, trace zips are unchanged.
- acda19d: A new `recordOrder` option (default off) records the order in which each page saw its `fetch` and XHR answers, `setTimeout`, `setInterval` and `requestAnimationFrame` callbacks and input events, and keeps it with a preserved test, so a later rerun can replay that order. Each test command's row also says where it fell in that order (one extra page call per command). With the option off, nothing is recorded and no page call is added.
- be95aee: A replay keeps the server out of the run: a `fetch` or `XMLHttpRequest` the recording does not have never reaches it. The page refuses one whose method and path the preserved run never requested before it leaves, as a network error does, and a call beyond the ones the recording made to a URL is failed at the intercept. A request whose URL changes every run, such as a cache-busting or session query, still matches: when its exact URL misses, it takes the next recorded call to the same method and path. The backend serves every recorded request with the responses, and each replayed rerun's log ends with what it blocked. Page loads, scripts, stylesheets and images still reach the server. Driver-side network rows now carry the request's destination, which tells a `fetch` or `XMLHttpRequest` apart from a page's own resources whether or not its body was kept. Each replayed test's report lists what it blocked (`ReplayReport.blocked`), and Compare reads a replay that blocked requests as still following its recording, adding how many it blocked and the first.
- 175a429: Replay network says whether it followed the recording. Every replayed test reports how far it followed its recording (the recorded responses it served and any call that reached the server instead, whether its requests were intercepted at all, the recorded events it released in order and any it could not, the recorded commands it never reached, and, when the run recorded its order, whether the page matched the recorded page at every step), and Compare's reading under Latest run starts with it: "Replay followed the recording: …", or "Replay left the recording: …" with the first place it did not, and then no reading of the baseline. The page checks run on every ordered replay whose recording supports them; there is no separate strict mode or option to choose.
- 4ee3648: A rerun the dashboard starts with `replayFrom` serves the preserved run's recorded responses instead of reaching the server. Once the session's WebDriver BiDi channel is up, the adapter reads the responses from the backend and intercepts their URLs; from the first test's start, each request to a method and URL takes the recorded response with the same occurrence, and any request with none, or whose recorded response the browser refuses, goes to the server. A session without BiDi, or a backend that has nothing recorded, runs against the server as before. Every session in the run counts on the same recording, so a test that opens its own driver continues the suite's count. When the run ends, the WebdriverIO service removes the intercepts it added, so a browser session that outlives the run (watch mode, a kept rerun session) serves its next run from the server. In Chrome and Edge a recorded page load or form submit is not intercepted and reaches the server, since ChromeDriver cannot answer a page load held while a click or other WebDriver command waits for it; `fetch` and `XMLHttpRequest` calls are still served.
- d877fc2: A command that is still running now shows in the Actions list. In WebdriverIO a page load or click (`url`, `navigateTo`, `click`, `elementClick`) appears the moment it starts, marked running, and turns into its finished row with its duration when it ends, so a test whose first page takes seconds to load no longer shows an empty list until it has. A wait's row, which every adapter already sends when the wait starts, is marked running the same way. The WebdriverIO launcher also opens the dashboard window alongside the first test instead of before it, so the tests no longer wait for the window's browser to start.
- b0533e7: With `recordOrder` on, each recorded event and command placement carries a hash of the page's DOM (taken again only once the DOM changed, not for animation frames) and a short list of what the page did since the event before, so a replay can check the page against the recording. An ordered replay's `Date` now reads the recorded page's date from the first released event on, rather than the replay's own.
- 1d92714: The dashboard's reruns of a WebdriverIO test reuse a browser session instead of starting everything again (`warmReruns`, on by default in live mode). The first rerun of a spec file starts a browser and keeps it open; every later rerun of that file runs in a worker that attaches to it, so it starts no launcher, driver or browser, and its pages load from the browser's cache. Before each such rerun the service resets the browser: extra windows closed, cookies deleted, the last origin's storage cleared and the page left on `about:blank`. Reruns the kept session cannot serve start as before: Run all, Cucumber, several capabilities, a runner other than the local one, a spec whose rerun is still running, or `warmReruns: false`. Stop ends the kept session, and closing the dashboard ends them all; the driver is stopped with it when WebdriverIO started it, while a driver the config names (a `port`, a host, a grid) is left running. A rerun that exits before it reaches the kept session, such as one whose edited config fails to load, ends that session, so the spec's next rerun starts a fresh browser. So does a rerun that ends without finishing its cleanup, killed or crashed partway, since its session may still hold what that run set up. The backend takes the handler through `setWarmRerunHandler`.

### Patch Changes

- 5eddc73: A request the browser answered and then gave up on keeps the status it was answered with. Chrome stops loading a script whose response is a 404 and reports the request as `net::ERR_ABORTED`, so a missing script was listed as status 0 with no response headers. It is now listed as 404 with its response headers, with `net::ERR_ABORTED` as the error. The same holds for a slow request, such as a long download cancelled after hundreds of other requests on a busy page have finished. A request that fails before any response, such as a blocked beacon, is still listed as status 0 with the error.
- 4a5c458: One read of the page collector now returns at most 6 MB of trace data, and the adapter reads again until nothing is left. On a heavy page, a test that ran for a few minutes could build a reply of over 20 MB, which Appium's Safari Web Inspector connection cannot carry: an older XCUITest driver exited, and a newer one lost that part of the trace. A single item over 16 MB is kept in a smaller form: a network row without its large bodies, a console entry without its arguments, or a cut error message. A DOM change is always kept whole.
- 5d04b62: A request still waiting for its answer when the test ends is now listed, with no status, instead of being left out. A test that timed out on a slow API showed every request but that one, so its trace read as if the page never sent it.

  - WebdriverIO lists each request when the browser sends it and completes the row when the answer arrives, as Selenium and Python already did.
  - Nightwatch, reading Chrome's performance log, keeps a request that started in one read of the log until a later read shows it finish. A request that started and finished in different reads was dropped before; one still open at a read is now listed with no status. Each hop of a redirect now gets a row of its own, with its 3xx status, as it already did with BiDi.
  - A trace now marks such a request as still in flight, so the player shows it that way rather than as a failed request with status 0, and `@wdio/opentelemetry` no longer counts it as failed. A request the browser gave up on still reads as failed, and traces written before this release read as they did.

- a2c2de5: jest's global `expect` and chai assertions now show up as rows in the Actions list and the trace, passing and failing, as `node:assert` ones already did. A matcher's row is named after the call, such as `expect.toBe`, `expect.not.toBe` or `expect.resolves.toEqual`, and a chai row as `expect.equal`, `assert.equal` or `assert`. A failing row carries the library's message and the values it compared, so a test that failed on a jest or chai assertion no longer has a trace that reads as passed. An assertion on a value read from the page targets the element it came from. The libraries' own errors and console output are unchanged, and with `captureAssertions: false` neither library records anything. Each assertion in a loop is now a row of its own rather than folding into the first.

  `transcript.md` names an assertion as it was called, as the trace's action list already did: a WebdriverIO `expect` row reads `expect.toHaveText(...)` and a Nightwatch `verify` row `verify.visible(...)`, where both read `assert.` before.

- e666c61: In a replayed rerun, each network row whose response the adapter served from the preserved run's recording carries `replayed: true`; a request it let through to the server does not. The Compare tab's network section marks those requests `replayed`, with a title saying the request was answered from the baseline's recording, and the Network tab's request details list them as served from the baseline's recording. Nightwatch marks them only with its `bidi: true` option, since without it its network rows do not come from WebDriver BiDi. A saved trace keeps the mark. A request that differs only because it reached the server, such as a page load in Chrome or Edge, is then told apart from one the recording answered.
- 439c4e8: Commands in a WebdriverIO Mocha run now carry the same test id as their test's row in the dashboard. WebdriverIO hands each test hook a copy of the Mocha test without its full title, so the service keyed commands on the bare test title while the reporter keyed the row on the full suite path. A per-test view the backend builds from those ids, such as a trace of one test, held none of the test's actions. Under Mocha's `parallelMode`, a test inside nested `describe` blocks still gets a different id, because WebdriverIO passes the hook only the innermost suite's title.
- 86ed7a0: With BiDi serving the session, a fetch or XHR the page makes is listed once and keeps its bodies. Its BiDi row now also carries the request and response bodies the page's own patch read. The WebdriverIO service and Nightwatch listed each fetch twice (a BiDi row without bodies beside the page's row), and Selenium kept only the BiDi row, so its fetch rows had no bodies in the Network tab or the trace. The page's XHR rows are now stamped when the request is sent rather than opened, which is when the browser starts it. A fetch called with a `Request` object is recorded with that request's method and headers, as fetch() sends it. A redirected fetch gives its request body to the row it was sent as and its response body to the row of the page it landed on, rather than listing the landed page's body on the 3xx row.
- 83ba290: A failing `expect` on a plain value, such as `expect(text).toContain('x')`, now shows as a red `expect.<matcher>` row at the `expect` call. Such a matcher is the bundled Jest one, which fires none of WebdriverIO's assertion hooks, and its error was taken for one an expect-webdriverio matcher had already recorded, so the Actions list showed no failure at all and Compare pointed at the command before it. This holds in Mocha, Jasmine and Cucumber steps, and for a failure that ends a test after the test caught an earlier matcher failure. The row carries the matcher's message, the expected value where the matcher reports one (Cucumber hands only the message), and a screenshot, unless a hook reloaded the session before the row was written.
- a9ecb26: A replay no longer reads "Replay left the recording: N calls to recorded URLs reached the server" for a page's own fonts, recorded responses that have no content, or a call the recorded run never got an answer to.

  - Chrome reports a font a stylesheet loads with an empty request destination, as it does for a `fetch` or XHR, so fonts were recorded as calls and held. Such a request is now recorded as a font, and left to the server with the page's other files.
  - A `fetch` or XHR's recorded response with no content (status 204, 205 or 304, or `content-length: 0`) is served from the recording with an empty body, where it went to the server because no body was kept.
  - A call the recorded run never got an answer to (no response headers), such as a long poll still open when the test ended, now stays open during a replay, as it did then, and is counted neither as served nor as reaching the server. It is failed when the run ends, so none is still open in a session kept for the next rerun.
  - A `fetch` or XHR row takes its status when its response starts, as Selenium's already did, so a stream still open when a test ends shows its status and a replay does not take it for a call that was never answered.

- ac823dc: A replayed test's report now includes the requests its page refused after the test's last command. At a replayed test's end the page is drained once more before the report is taken, so such a request is listed under that test instead of the next one, or under none for a suite's last test.
- 83dd59f: WebdriverIO network rows are now built by the same code as Selenium's and Nightwatch's, so the three adapters list requests alike.

  - A request's duration comes from the browser's own fetch timings, so it no longer includes the time the event took to reach the test runner.
  - A request the browser gave up on before any answer is typed by its URL, such as `script` for a `.js` file, instead of `other`.
  - A response's type comes from the browser's reported MIME type rather than its `content-type` header; a response with neither is still typed by its URL.
  - Row ids no longer start with the send time.
  - At most 5000 requests are tracked at once, as with the other adapters; one still waiting keeps its place over finished ones.

  For every adapter that reads WebDriver BiDi network events:

  - A response served from the browser's cache shows its own short duration. Chrome reports a cache hit with the timings of the download that filled the cache, so every later load of a cached script showed the first download's duration.
  - A response that received 0 bytes, such as a 204, shows a size of 0 B instead of none.
  - A page load's HTML is no longer held a second time in the list of tracked requests, so it is freed with the test's other rows.

- f5eb5a0: A trace's accessibility snapshot escapes a quote or backslash inside an element's name or purpose, marking such a value with a leading backslash, so a name such as `Press "  →  next` no longer makes the A11y tab copy and highlight the wrong locator. Names with neither are written as before, and snapshots in traces written before this, backslashes included, still read as they did.
- f936688: On WebdriverIO 9 and 10.0, an element command such as `click` or `setValue` that WebdriverIO retried after a stale element, or after waiting for the element to become interactable, is now one row with the outcome the test got. Before, the failed first attempt closed the command's row with its error and the retry added a second row, so a test that passed read as failed in the trace. A retry that fails too still shows as one failed row, with the arguments the test passed, such as the value of a `setValue`. WebdriverIO 10.2 and later were not affected.
- bc00499: An ordered replay now checks a timer or animation frame it fires ahead of a click or typing command against the recording, as it checks every other event it releases, so a difference in what that event did is reported instead of passing as followed.
- 4aca90d: The trace player shows the response body of a fetch or XHR call captured in the page. The trace zip stored the body, but it wrote the row's mime type as empty, so the player treated the body as binary and left it out. The zip now takes the mime type from the response's `content-type` header, and the player reads it from there for zips written before this fix.
- ced0b70: A trace zip keeps why the browser gave up on a request. A request answered and then cancelled, such as a 404 script Chrome stops loading or a response cancelled mid-download, keeps the status it was answered with, so its error is what marks it failed. The zip now stores that error beside the status, and the trace player shows it. `wdio-otel` reports such a request as `http.request.failed`, whatever its status, with the error in `error.message`.
- cd63bc7: A `waitUntil` row's title shows the test's own condition again, instead of the wrapper the service runs it in.
- ba156c8: Under WebdriverIO's watch mode (`wdio run --watch`), every run now reaches the dashboard, not only the first. Each rerun forks a new worker that attaches to the last run's browser session, and WebdriverIO hands that worker capabilities without the dashboard's address, so it reported nowhere. The launcher now also puts the address in the environment every worker it forks inherits, and a worker whose capabilities lack it reports there.
- 56bf6bb: A passing `expect` on a plain value, such as `expect(password).toMatch(/^.{6,}$/)`, now shows as an `expect.<matcher>` row at the `expect` call, so a passing rerun no longer reads in Compare as one command short of its baseline. Such a matcher is the bundled Jest one, which fires none of WebdriverIO's assertion hooks. The rows cover the global `expect` and `import { expect } from '@wdio/globals'`, keep `.not`, `.resolves` and `.rejects` in their name, nest in their Cucumber step, and are written when the matcher settles, in order with the test's commands. A failing one is a single row carrying the matcher's message, the expected value and the received one, with a screenshot of the page once the test ends, unless a hook reloaded the session first. Element, browser and mock matchers keep their rows as before, and an element or browser matcher given its own options, such as `toHaveText(x, { wait: 0 })`, which fires no assertion hook in expect-webdriverio up to 8.1.0, now gets its row too, folded into the read it made. An `expect` in a `waitUntil` condition nests under the wait's row, one row per `expect` that each poll replaces, rather than a row per poll; an `expect` outside the condition stays a row of its own, even while a wait runs. `captureAssertions: false` records none of these.
- 39196df: With `recordOrder`, a WebdriverIO command's row now starts once its place in the page order is read, as it already did in an ordered replay. An answer that reached the page while the mark was read no longer shows as arriving during the command, so Compare no longer flags a false "order" difference for it against a replay.
- Updated dependencies [868a2de]
- Updated dependencies [4a5c458]
- Updated dependencies [7a565e1]
- Updated dependencies [5d04b62]
- Updated dependencies [9cac084]
- Updated dependencies [e666c61]
- Updated dependencies [86ed7a0]
- Updated dependencies [18285f3]
- Updated dependencies [4a9c4e8]
- Updated dependencies [bc7404c]
- Updated dependencies [d23315c]
- Updated dependencies [acda19d]
- Updated dependencies [be95aee]
- Updated dependencies [175a429]
- Updated dependencies [a9ecb26]
- Updated dependencies [d1d047b]
- Updated dependencies [731d3f2]
- Updated dependencies [b0533e7]
- Updated dependencies [4aca90d]
- Updated dependencies [ced0b70]
- Updated dependencies [1d92714]
  - @wdio/devtools-backend@2.4.0
  - @wdio/devtools-script@1.10.0

## 11.3.0

### Minor Changes

- 3b30a8b: The artifacts manifest format changed incompatibly. Artifact paths are relative to the manifest's directory (a path on another Windows drive stays absolute), and `tests[].specFile` is relative to the working directory when it lies under it. The manifest now carries `manifestVersion: 2`, so a reader can tell it from the older format. A script that read the absolute artifact path must resolve it against the manifest's directory.
- 3b30a8b: The artifacts manifest (`devtools-artifacts-<sessionId>.json`) now carries each test's start and end time and framework-reported duration, and the failure message of its final attempt, so reporters can build a per-test record without opening the trace zip. The WebdriverIO service writes Cucumber scenario durations from wall-clock time, since WDIO's Cucumber duration is only the nanoseconds field of the worst step.
- 3b30a8b: The artifacts manifest now carries the run's `runId`, the parent trace context from `TRACEPARENT` when set, the browser name, version and platform, and an `attempts[]` list per test, with `final: true` on the attempt that decided the test. Each attempt entry holds a span id minted when the attempt starts, a trace id, and its own `error`. With a valid `TRACEPARENT`, every attempt carries the parent's trace id. Without one, every attempt of one test shares a trace id derived from the run id (`DEVTOOLS_RUN_ID`) and the test's uid, so a run id reused across runs puts the same test's attempts from those runs in one trace. Attempt numbers no longer repeat within a worker.
- c83d10f: Typed passwords and credentials are now redacted by default. Before a test types into an `<input type="password">` (WebdriverIO `setValue` / `addValue`, Selenium `sendKeys`, Nightwatch `setValue` / `setPassword` / `sendKeys` / `updateValue`), the adapter reads the field's type, one driver round trip capped at 2 s, and for a password field replaces the typed value with `••••`, a fixed placeholder that hides its length, in the row that types it and in everything sent or written after it: command rows, results and errors, `transcript.md`, console lines and captured stdout, network URLs, headers and bodies, the DOM and its mutations, the element and accessibility captures, the test source and the suite tree. The values of `Authorization`, `Proxy-Authorization`, `Cookie` and `Set-Cookie` in every network row and the trace's HAR are replaced too, keeping the header names, as are the cookie values a navigation row records and the `value` of every cookie a command returns. All of it follows `maskInputs`: `maskInputs: false` turns it off with the page masking.

  New `secrets` option for any other value, redacted from the start of the run:

  ```ts
  secrets: ["SuperSecretPassword!", { env: "LOGIN_PASSWORD" }];
  ```

  A string is the value; `{ env: 'NAME' }` reads it from that environment variable when the adapter starts. A value shorter than 4 characters, or an unset variable, is skipped, and one warning gives the count of skipped entries, never a value or a variable name. A value inside a longer string is replaced, as are its JSON-escaped, URL-encoded and form-encoded forms and a typing row with special keys such as Shift pressed between its parts; a per-spec or per-test archive written before a later test typed a password is rewritten without it at the end of the run; a prefix of a value is not, since the page already masks a password field's own keystrokes. A secret on a JavaScript runner's command line reaches the dashboard's Run-all and Rerun commands as `••••`; pass it through an environment variable. Not redacted: screenshots and the screencast (pixels), base64 data such as an image, keys sent with no target element, a value typed into a field that is not a password field unless it is listed, and frames a live dashboard received before the password was typed (the test source, the login page's text), an Allure attachment made before a later test typed it, a password written in pieces across string literals in the test source; see the README's "Secret redaction" section.

- 5fa1424: Add `mode: 'telemetry'`. It skips the DevTools backend and UI window, takes no per-action capture, screencast or zip, and still runs the test lifecycle. At session end it writes the `devtools-artifacts-<sessionId>.json` manifest, which lists each test's state and the trace id of every attempt, so a run can be linked to its traces without recording them. Live and trace modes are unchanged.

### Patch Changes

- cc8ab36: In trace mode the Appium reads `isElementDisplayed`, `getContexts`, `getCurrentContext`, `getCurrentActivity`, `getCurrentPackage`, `isKeyboardShown`, `isLocked`, `queryAppState`, `isAppInstalled`, `getSettings` and `getStatus` no longer count as commands that change the screen. When one of them follows a test's last action, the end-of-test capture is named after that action rather than after the read, and the next action's capture is stamped at that action's end.
- 3b30a8b: A Cucumber scenario that was queued before the Selenium driver existed is now stamped with its `.feature` file, so the artifacts manifest lists it as a scenario rather than a feature. `attempts[].endTime` in the manifest now ends when the test ends, not after the service has waited for its command hooks to settle.
- d2dc04c: The dashboard builds the same Cucumber tree on WebdriverIO 9.x and 10.2. A plain scenario, and a scenario reported as a test with `scenarioLevelReporter`, no longer take part of their id from WebdriverIO's feature id, whose form 10.2 changed to the file's path from `rootDir`; on 9.x, two feature files with the same name in one worker both reach the dashboard. A failed Cucumber hook (`BeforeAll`/`AfterAll` of a feature, `Before`/`After` of a scenario) shows as a failed row of the feature or scenario it belongs to, in sequential and parallel (`parallelMode: 'contexts'`) runs alike, an `AfterAll` below the scenarios, and each failed hook is its own row (`After`, `After #2`). A retried test is one row: its next attempt replaces the failed one on the same id and carries the retry count, the same-titled tests of parallel contexts each keep their own, and the failed attempt is recorded against the test that was retried in the per-test attempt ledger that the retry-aware trace policies read. When a Cucumber scenario runs again after a retry, the dashboard drops the earlier attempt's rows, so a failed hook of that attempt no longer stays under a scenario that passed, and a new run of a feature or scenario drops its earlier failed hook rows, so a hook that now passes leaves no failure behind.
- 930c66d: Capture the page a cucumber scenario ended on at its last step, or at the step that failed, before the user's `After` hooks run. A hook that ended or reloaded the session left the scenario's last action and assertions showing a blank `about:blank` page, so a failing scenario had no picture of its failure. A session that a hook replaced after a test's last action is never captured as that test's last page, at test end or at worker end.
- f536287: A Cucumber scenario keeps its row in the dashboard when WebdriverIO reports no line for it. Its id no longer depends on the worker slot or on its position among the scenarios a run selected, so running it in another worker, with `--spec file:line`, a tag filter or a rerun from the dashboard updates the same row. A scenario outline example takes the line of its own row in the Examples table, also when the outline is not the first scenario of the file, when the outline's name contains placeholders, or when it runs alone; a scenario is found by its exact title, and a plain scenario no longer takes the Examples line of an outline below it.
- a942123: Without a CDP screencast (Safari, Appium), the `filmstrip` recorder no longer queues its screenshots in front of the test. It skips a poll while a command or a per-action capture holds the driver (polling anyway once the newest frame is three intervals old, so the longest gap is about three intervals plus one screenshot, but never during a click, typing or a capture), keeps each per-action capture's screenshot as a filmstrip frame, and skips the poll that would only repeat it. The interval and the filmstrip default are unchanged, and Chrome's CDP push mode is untouched. With `DEVTOOLS_CAPTURE_TIMING=1`, the report adds a `filmstrip recorder` line: the screenshots the recorder took and their time, the polls it skipped and why, and the capture screenshots it kept as frames.

  A Nightwatch driver window opens only for input commands, commands the trace maps to an action, and known driver reads, so a command that never calls back from the driver, such as `browser.element()`, `actions()` or a custom command that never calls its `done` callback, no longer holds the poll for its full bound. The service's own injection calls, made when a session is re-armed after `reloadSession` or a context change, open no driver window either, so they no longer replace the window of the user command that ran alongside them.

- 3b30a8b: The artifacts manifest lists each Cucumber scenario once and no longer lists its steps as tests, and a scenario's entry now carries its attempt.
- 5fa1424: The ignored-options warning now names `emitArtifactsManifest` when the active mode ignores it.
- 8f55484: Native per-action snapshots generate element locators once instead of twice: the element list reuses the locators already built for the visible elements. In a local benchmark on an 846 KB page source, a capture's locator work dropped from 3.2 s to 0.8 s. A name containing `&`, `<` or `"` is now recognised as unique again, so such an element keeps its accessibility-id locator instead of falling back to XPath. The element tree `@wdio/elements` returns now carries those locators, so a snapshot serialized from it reuses them, and two same-type elements with identical bounds no longer share one `.instance()` index. `minAttributeCount` no longer counts the internal `_`-prefixed attributes the tree carries.
- 2312829: The npm description and keywords of each adapter and the backend now say what it is for: debugging tests in that framework, with a live dashboard and replayable trace files. The repository link of the service, backend, app and script packages now points at the folder each one lives in, so npm's link to the source no longer leads to a missing page.
- 3b30a8b: A retried test's per-test screenshot is kept per attempt. Each attempt's file and manifest entry carry the attempt, so a retry no longer overwrites the earlier attempt's screenshot.
- 785a5ca: On Chrome 156 and 157, a capture call that never answers no longer hangs the test. Those versions never answer a WebDriver BiDi command for a tab opened by `window.open()` (crbug 571161446, fixed in Chrome 158.0.8106.0). On those two versions, outside Appium, the BiDi preload registration and the console and network subscriptions give up after 10 s and the session falls back to per-document injection and the page's own console and network; a registration that answers later is removed again and registers nothing. In the WebdriverIO and Selenium adapters, a collector drain or injection gives up after 5 s and a screenshot, url or performance read after 4 s. A call that runs out is skipped and the test carries on, and the first one in a session logs a warning naming the bug. Capture keeps trying the popup, so while the test is on a hung popup each capture call aimed at it pays its ceiling. Every other browser, and every Appium session, waits on capture exactly as before. Popup flows need Chrome 155 or 158+ for full capture while the bug is live.
- 257e7fb: Secret redaction also replaces a secret's XML-escaped form, with `&`, `<`, `>` and `"` written as `&amp;`, `&lt;`, `&gt;` and `&quot;`, which is how a native app's page source carries a value in an attribute. `token&1234` in such a source is `token&amp;1234`, and was left in place before.
- 3974efe: A console line or network request sent while the adapter is still reading whether a typed field is a password is now held until that read settles (at most 2 s) and then sent with the password redacted. Before, a frame the typing itself set off could reach the live dashboard before the password was learned. A per-test archive rewritten at the end of the run now also redacts a stored body that is only a number, such as a numeric password.
- 28e6bf8: Keep the time spent retrying on a command's row. A command that polled several times, folded into one row, now starts at its first poll instead of its last, and a WebdriverIO `expect` matcher's row starts when the matcher began, so its retrying (up to the default 10 s wait) shows on the row instead of as an empty gap before it.
- 68a8b2e: The published type declarations are now self-contained. They imported types from internal packages that are not published (the service through `../packages/...` paths outside the installed package, the others from `@wdio/devtools-shared`), so a consumer got `TS2307` with `skipLibCheck` off, and with it on the options inherited from the shared base were missing: a typed `ServiceOptions` rejected `mode`, `traceGranularity` and the other DevTools options as unknown properties. Those types are now declared in each package. The service ships one declaration file per entry (`index`, `types`, `launcher`) instead of one per source file.
- f5d7d06: The service no longer redeclares `browser.getPuppeteer` as optional. WebdriverIO 9 and 10 already declare it, and the service's `getPuppeteer?: () => Promise<unknown>` on the global `WebdriverIO.Browser` clashed with theirs, so a project type-checking with `skipLibCheck` off got `TS2430: Interface 'Browser' incorrectly extends interface 'BrowserCommandsType'` from the service's types.
- 8f55484: In trace mode, a test's first command no longer reads the page again when only lookups and reads ran since the previous test's end-of-test capture and a fresh screenshot still matches that capture's frame; it reuses that frame. A wait, an `execute`, any other command, a session reload, or an end frame without a screenshot or without elements still triggers a new capture. The match is exact, so any pixel change, such as a blinking text caret in a focused field, still takes a new capture. On a native iOS session with an unchanged screen this saves one page-source read (about 0.6 to 0.8 s) for every test after the first.
- 3b30a8b: A test run by a `specFileRetries` rerun records its real attempt number instead of 0, so `on-first-retry` now retains a rerun's trace and `retain-on-first-failure` does not.
- f3ba1f4: A typed value is now redacted when the adapter could not check whether its field is a password field: the field-type read failed, timed out, or, on Nightwatch, could not be issued because the field is located by neither CSS nor XPath or has no selector. Previously the value was left as typed and the password could reach the dashboard and the trace. The run logs one warning that names no value. Nightwatch's `setPassword` is now taken as a password without reading the field.
- e74e56c: List network responses that carry no `content-type`, such as a redirect, a 204 or a CORS preflight, which were dropped before. A form submit answered by a redirect now shows its `POST` with the 3xx status beside the page the browser loaded next, each hop a row of its own.
- 488f142: Pick up `ws` 8.23.0, a security fix: a peer that floods pings can no longer make the WebSocket server or client buffer pongs without bound.
- Updated dependencies [4f7e9f3]
- Updated dependencies [8f55484]
- Updated dependencies [2312829]
- Updated dependencies [257e7fb]
- Updated dependencies [c83d10f]
- Updated dependencies [3974efe]
- Updated dependencies [68a8b2e]
- Updated dependencies [488f142]
  - @wdio/elements@1.3.1
  - @wdio/devtools-backend@2.3.0
  - @wdio/devtools-script@1.9.1

## 11.2.0

### Minor Changes

- 09ddb75: Setting `DEVTOOLS_CAPTURE_TIMING=1` on a trace-mode run times every per-action capture. When the trace is written, the run prints a table with each probe's count, total, median, p95 and max (url, title, page source, accessibility tree, element list, screenshot, and the in-process step that builds the snapshot), plus how much of the run's wall time went to capturing. The raw records are appended to `capture-timing-<pid>.ndjson` beside the trace. Each record names the command and whether the capture was a wait's or a matcher's poll. The variable only measures: nothing is captured differently, and with it unset nothing is timed or written.
- 5ef8f48: Password fields are now masked in the replayed page by default, in live and trace mode alike. The collector replaces the value of every `<input type="password">` with `••••`, a fixed placeholder that hides its length, before it leaves the browser: the DOM anchor, the per-keystroke field-state records and `value` attribute mutations all carry the placeholder, and a field a show-password toggle turned into a text input stays masked. Other fields are recorded as typed, and command rows (the Actions list, the trace's action titles, `transcript.md`) keep the real typed text, password included.

  Two options control it: `maskSelectors: ['.account-number']` also masks the text, value and text-bearing attributes (`aria-label`, `title`, `alt`, `placeholder`) of every element a CSS selector matches in the replayed page (the A11y tab and the element list then name it `••••` and never locate it by its text), and `maskInputs: false` turns the password masking off. Masking only changes the replayed page: the typed password is still in its command row, and screenshots, console lines and request bodies are not masked; see the README's "Password masking" section.

- 9b17206: `getSnapshot` can now render with `@wdio/snapshot`, the renderer behind `wdio session snapshot --selectors`. It is used on WebdriverIO 10.2 (prereleases included) with `@wdio/snapshot` 10.x from 10.2 resolvable (`npm i -D @wdio/snapshot`, declared as an optional peer `^10.2.0`); otherwise, including on WebdriverIO 9 and 10.0–10.1, the current output is kept. The result gains `format: 'legacy' | 'snapshot'`, and on the snapshot path `refs`; `elements` is filled on both paths. `inViewportOnly` defaults to viewport-only on both renderers. `browser.getSnapshot()` in the service defaults to the viewport on both. Existing code keeps compiling. With npm, `@wdio/cli` 10.2 already brings `@wdio/snapshot` (through `@wdio/session`), so a WebdriverIO 10.2 project that installed the CLI renders with `@wdio/snapshot` unless it removes it; without the CLI, install it yourself. `browser.getSnapshot()` and the service's options are now typed for consumers of `@wdio/devtools-service`: the `WebdriverIO` augmentation was declared module-local and never applied.
- 671aa04: Trace mode now stores the stylesheets and fonts the page used, and the player replays them from the archive instead of the site under test, so a replayed page renders the same after the site changes, for a site the viewer cannot reach, and in the hosted player for an `http` site. The new `traceResources` option is `'styles'` by default and `'none'` to store nothing; images still load from the site. Each resource is read back by the page collector from the browser's HTTP cache (cross-origin only where the site allows CORS), stored once per archive by content hash and only when that archive's pages reference it, and capped at 1 MiB per resource and 8 MiB per archive. Those reads do not appear as network rows. Live mode is unchanged and reads nothing back.

### Patch Changes

- 0860e10: Trace mode no longer takes a page capture (screenshot plus page source, and DOM on web) for reads, waits and lookups such as `getText`, `isDisplayed`, `waitForDisplayed` or `findElement`. Those rows still appear in the trace and show the page as of the last command that took a capture (any command except reads, waits, lookups and asserts). Each capture costs a full page-source round trip, which on iOS is slow enough that a suite making a dozen interactions spent most of its time capturing reads: one reported run went from 3:10 to 7:10 in trace mode. The first traced command of each test is still captured even when it is a read, so a test that starts by reading has a frame to show (on Nightwatch's `describe`/`it` interface, the first of each module).

  Selenium and Nightwatch now capture every other command, including ones that can navigate but are not in the action map (`executeScript`, `actions`, Nightwatch `submitForm`), and take one more capture at a test's end when reads follow its last capture, so a click that returns before its navigation commits no longer leaves the reads showing the page it left. The WDIO service keeps its page-changing gate.

- e50c3b0: A trace zip stores each action screenshot once. The `frame-snapshot` event for an action used to carry its screenshot again as base64 inside the page it describes, beside the same screenshot under `resources/`; it now references that file through `resourceOverrides`, which a trace viewer resolves to the stored image. On a WebdriverIO cucumber example trace this takes the zip from 1.63 MB to 1.10 MB and `trace.trace` from 538 KB to 5 KB. The DevTools trace player reads such a zip as before.
- 771f3a9: Reject non-2xx WebDriver HTTP probe replies before they are treated as screenshot payloads, and ignore non-string screenshots across action snapshot capture, screencast polling, and trace export so a late screenshot after session teardown never aborts writing the trace zip.
- 730a86d: A trace's screenshots are named by their actual image format. A PNG capture used to be stored as `resources/<page>-<timestamp>.jpeg`, so a viewer that takes the content type from the file name served it as `image/jpeg`; it is now `.png`, and so is a PNG frame of the dense filmstrip. Traces written before this change still open.
- 7aa154b: The accessibility-tree and interactable-element scripts now share one copy of the accessible-name steps they had in common. Names, locators and every export are unchanged.
- 9b17206: Ship the `show-trace` bin the package has always declared. The file was never committed, so `npx show-trace <trace.zip>` failed in a project that installed only this adapter.
- d581e53: A wait that times out while the service is still capturing one of its polls (taking that row's screenshot, for example) now shows as failed with its timeout error. WebdriverIO skips every command hook while another is running, so the wait's own `afterCommand` never ran and its row stayed open with no error, as if it had passed; the poll's hook, still running when the test ended, could also swallow the next test's first command. At the end of each test, step or scenario the service now waits for its own command hooks to finish and closes any wait still open, with the test's outcome: its error if it failed (an assertion failure stays on the assertion's own row) or as passed if it did not.
- 61f64de: Print the path of every trace a run wrote when the worker finishes. The path was only logged at `info` level, which the usual `logLevel: 'warn'` hides, so a trace-mode run ended without saying where its trace went.
- Updated dependencies [e50c3b0]
- Updated dependencies [d0f8f2a]
- Updated dependencies [5ef8f48]
- Updated dependencies [0ae4f43]
- Updated dependencies [7781c2a]
- Updated dependencies [771f3a9]
- Updated dependencies [730a86d]
- Updated dependencies [7aa154b]
- Updated dependencies [9b17206]
- Updated dependencies [671aa04]
- Updated dependencies [5b5d921]
- Updated dependencies [9b17206]
  - @wdio/devtools-backend@2.2.0
  - @wdio/devtools-script@1.9.0
  - @wdio/elements@1.3.0

## 11.1.0

### Minor Changes

- 97e099f: Require Node.js 22.23.4, 24.22.1, 26.12.1 or a later release of these lines. These are the first releases with the updated CA store for the eMudhra intermediate CA compromise ("ca-cert (eMudhra Intermediate CA Compromise) on 26.x, 24.x, 22.x" in the [October 2026 security releases](https://nodejs.org/en/blog/vulnerability/october-2026-security-releases)). Older versions trust intermediates whose private keys are public. `engines` only warns, except with Yarn 1 or `npm --engine-strict`.

### Patch Changes

- 2d83d68: A `node:assert` row only names an element read in the same test (or Cucumber scenario). An assertion in a later test, such as `assert.ok(true)`, no longer boxes an element an earlier test read the same value from. With the WebdriverIO service, a `browser.getTitle()` issued while one of the service's own title reads is still pending keeps its row in the Actions list.
- a12fcd9: A command's source location no longer points into the adapter's own sources when the run has source maps enabled (for example under `tsx`) inside the devtools workspace; it names the test file again. A command with no user call site now carries no `callSource` instead of the `unknown:0` placeholder, and a malformed stack frame can no longer throw out of call-site detection.
- 0b4c91e: A test file sitting directly inside a `node_modules` folder no longer gets its video and trace written next to it; output falls back to the config or working directory, as it already did for a test file deeper inside `node_modules`. Capabilities given as an array are no longer read as a native mobile session.
- 132a838: A navigation row's summary shows its load time in milliseconds to two decimals, such as `246.40 ms`. The full-precision timings stay in the row's performance data.
- b6bed61: A command row can now name the row whose execution issued it (`parentId`), and the dashboard and the trace player nest such rows under that row, collapsed by default and open when it failed or holds the selected row. Selecting a nested row replays its page exactly as a top-level row does. This is how a wait shows the commands its condition issued. A command that failed under a wait that then passed is a poll the wait retried past: it renders neutral, with its error as the row's tooltip, stays out of the Errors tab and is not written as a failed action in the trace. Under a wait that timed out, its commands keep their errors. A trace recorded without nested rows reads back unchanged.
- 2f7273e: Navigation rows carry their performance timings again. The script that reads them ran in the browser but never returned its result to the adapter, so every navigation row was left without load timings, cookies or document info.
- e7dc8e0: A `node:assert` row names the element whose read produced the asserted value, and none for a page-level value: `assert.notEqual(await browser.getTitle(), 'Secure Area')` no longer boxes the last element the test resolved. The test's own `browser.getTitle()` is now a `Page.getTitle` row in the Actions list, as in the other adapters.
- 14977b9: A wait (`waitUntil`, `waitForExist`, `waitForDisplayed`, `waitForEnabled`, `waitForClickable`) is one row that appears as soon as it starts and is updated when it ends, carrying the timeout error if it timed out. The commands it issued, the reads in a `waitUntil` condition or an element wait's polls, are listed under it, one row per distinct call, collapsed by default in the Actions list and the trace player. A wait inside a `waitUntil` condition nests the same way. Commands outside a wait are listed exactly as before.
- Updated dependencies [0b4c91e]
- Updated dependencies [b6bed61]
- Updated dependencies [4b2f233]
- Updated dependencies [97e099f]
- Updated dependencies [0b6216a]
  - @wdio/devtools-backend@2.1.0

## 11.0.0

### Major Changes

- 929f99b: The package requires Node 22.19 or newer and says so in `engines`, because the backend it installs now does. The WebdriverIO peer range stays `^9 || ^10`; a WebdriverIO 9 project on Node 22 is unaffected, while Node 18 and 20, both past end of life, are no longer supported.

### Minor Changes

- 69da879: Capture a native app's network in the Network tab through the appium-interceptor plugin. A native Appium session has no document and no BiDi network events, so its requests were never visible. When the session sets `appium:intercept: true` and Appium runs with `--use-plugins=appium-interceptor`, the service now lists each request the plugin's proxy recorded, with method, URL, status, headers and bodies, in live and trace mode. Without the plugin the session runs as before and a warning is logged.
- 146e214: Capture network requests on browsers without WebDriver BiDi: Safari, and every session Appium serves. Network capture rode on BiDi (or, in Nightwatch, Chrome's performance log), so those sessions showed an empty Network tab. The injected page collector now also reads the document's Resource Timing buffer, which every browser keeps: the document, scripts, styles, images and fonts, each with its timing phases and size, and on Chromium its status. It reads the buffer at install, so loads made before the collector existed are included, then observes. The collector's existing `fetch`/`XMLHttpRequest` patch keeps supplying headers, status and bodies for the calls the page makes, and a request both saw is listed once.

  What Resource Timing cannot see is stated rather than left blank: the detail card of such a request names that this browser exposes no headers or body for it (and on Safari no status), a request with no status is coloured as unknown rather than as still in flight, the method column is a dash where the browser names none, and the trace's `trace.network` entry carries `_source: "resource-timing"` and the captured `_resourceType` so a reopened trace renders the same row rather than a failed request. When BiDi is serving a session, the Resource Timing rows are dropped at ingest, so Chrome sessions are unchanged. Serving means delivering, not subscribed: against Appium 3.7's XCUITest driver the BiDi inspectors attach and then send no event, so each adapter now counts BiDi as a source only once a network event has arrived (the Selenium adapter applies the same rule to its console gate). Nightwatch's performance log, which is read after the page is drained, now upgrades the page's row for each load in place with the headers and status it has, so a Chrome session lists each request once and a Safari or Appium session whose capabilities still name a performance log is not left with an empty tab. A native app session has no document and still has no network capture, because the driver exposes none. A mobile Chrome session, which opens on the browser's own new-tab page before the first navigation, no longer lists that page, and a second injection of the collector into a document keeps the first one instead of replacing it and dropping what it had buffered. A `driver.wait()` in a Selenium test now shows as the one command the test made rather than a row per poll. Safari delivers synthesized clicks only to its frontmost window and reports success either way, so once the live dashboard took the front every click reached nothing. The Selenium adapter now brings the session's own window forward before each element click, key input, clear or submit on Safari, and opens its dashboard behind it; the WDIO service, Nightwatch and Python bring Safari forward once after the session starts. The collector injected into a loaded page no longer waits for an animation frame before it starts listening, which on Safari under automation could be never, so a live run on Safari no longer replays an unchanging page with empty fields. On a browser without document-start injection (Safari, Appium), the Selenium adapter's navigation now resolves only once the collector is in the destination, so typing that follows a navigation is captured instead of racing the injection, and the collector's DOM anchor carries each form control's current value and checked state, so a form typed into before the collector arrived no longer replays empty.

### Patch Changes

- f6a9548: Trace mode no longer slows iOS native tests down the way it did. Each action's snapshot builds element locators from the app's page source, and every uniqueness check scanned the whole document, so the cost grew with the square of the screen's size: 23.5 s for one snapshot of a 750 KB iOS page source. The page source is now indexed once per snapshot, which brings the same snapshot to under 0.3 s with identical locators. Android, whose page sources are smaller and flatter, gains too but was far less affected.
- 8c0ac42: The config file now reaches a dashboard the service attaches to, and a failed command's row carries the browser's own error message. The `config` frame was sent from `beforeSession` on a capturer with no socket, so it was dropped every run and only a backend the launcher itself started, which inherits the path from the environment, ever learned the file. The row stored the raw `Error`, whose message is non-enumerable, so the live socket received `{}`; it is now serialized, and webdriver's `WebDriverError: <message> when running "<endpoint>" with method "<M>"` decoration is stripped so the Errors tab shows what the browser said, as it does for the other adapters.
- 6319b9c: An element whose parent is a WebdriverIO 10 browsing context now resolves to its browser when the collector is injected, as `@wdio/utils` resolves it; before, the walk up the parent chain stopped at the context.
- Updated dependencies [f6a9548]
- Updated dependencies [146e214]
- Updated dependencies [929f99b]
- Updated dependencies [86fb9c5]
  - @wdio/elements@1.2.1
  - @wdio/devtools-script@1.8.0
  - @wdio/devtools-backend@2.0.0

## 10.11.0

### Minor Changes

- 9ef8a33: Accept WebdriverIO 10 as a peer. The service required `webdriverio` `^9.19.1` and `@wdio/protocols` at exactly `9.30.1`, and `@wdio/elements` required `webdriverio` `^9.0.0`, so adding either to a v10 project conflicted with the project's own `webdriverio` and `@wdio/protocols`. Both majors are now accepted. The service uses none of the APIs v10 removed: its `addCommand` call already passes no third argument, and assertion folding keys on the matcher's value-read command, not on the matcher name that v10 now reports as the alias.

### Patch Changes

- bd0d9e9: Open the dashboard window over WebDriver and stop requiring the `devtools` package. The launcher opened it with `automationProtocol: 'devtools'`, which loads the `devtools` package. The service listed `devtools` `^8.42.0` as a peer, so npm installed it and an old Puppeteer into every project, and on WebdriverIO 10 the dashboard window failed to open when it was absent (`Couldn't find automation protocol "devtools"`). The window now opens through chromedriver, the same way the test sessions do, still without the "controlled by automated test software" bar, and `devtools` is no longer a peer.
- a4847ee: Build the dashboard with preact 11, which renders the DOM replay. Raise the `ws` floor to 8.22.0 for every adapter and the backend, and the service's `@babel/traverse` and `@babel/types` floors to 7.29.8. Babel stays on 7: Babel 8 requires Node 22.18 or newer, and the service runs inside WebdriverIO 9 projects that support Node 18.20 and up.
- a8ca108: Use the project's own `@wdio/types`, `@wdio/logger` and `@wdio/reporter` instead of pinned copies. The service pinned them at exact 9.x versions in `dependencies`, so a WebdriverIO 10 project installed a second set beside its own. On v10 that made the service class fail to type-check when passed directly in `services` (`[DevToolsHookService, options]`), because its types came from the 9.x copy. They are now peers accepting 9 and 10: `webdriverio` already brings the first two, and npm and pnpm install a missing `@wdio/reporter` automatically.
- Updated dependencies [9ef8a33]
- Updated dependencies [a4847ee]
- Updated dependencies [f49e9f4]
- Updated dependencies [dc2ae05]
- Updated dependencies [954faec]
  - @wdio/elements@1.2.0
  - @wdio/devtools-backend@1.11.2
  - @wdio/devtools-script@1.7.5

## 10.10.0

### Minor Changes

- f8f6ffd: Carry a native mobile session's viewport, capabilities and device into the trace. A native Appium session produced a zip claiming `viewport: 1280x720` and `browserName: chromium` — both the exporter's own fallbacks rather than anything measured. Three separate causes had to be fixed together, because none of them is useful alone.

  The values were never read: the WDIO service skipped its metadata send entirely for a native session, because it resolves the viewport from `window.visualViewport` and a native app has no DOM. It now reads the window off the driver instead (`getWindowSize`, measured at 1080x2219 on a Pixel 7 — the window minus the navigation bar), and degrades to no viewport rather than failing the session if that read is refused.

  Reading them would not have been enough: the capturer's `metadata` — the copy the exporter serializes — was only ever written by the page-side collector's payload, while `sendUpstream` merely transmits. A value resolved on the driver therefore reached a live dashboard and was dropped before the zip. `SessionCapturer.mergeMetadata` now stores as well as publishes, and merges rather than replaces so a later push naming only a url cannot wipe the device.

  And there was nowhere in the zip to put the device: `browserName` is normalized to `chromium` for android/iOS, `platform` names the HOST OS, and the reader rebuilt capabilities as `{ browserName }` alone, so the device survived only as prose inside `title` and every consumer re-derived "was this a phone?" from a heuristic. A `DeviceInfo` type and a single `deviceFromCapabilities` reader now live in shared, the zip states it as a `device` extension field on `context-options` (the same pattern the existing `runner` field uses), and the trace reader narrows it back in and puts the platform back onto the rebuilt capabilities. The naming order is what real hardware requires: `appium:deviceName` then `deviceModel` then `deviceName`, rejecting any candidate that merely repeats the udid — a device cloud reports an Android serial as both `deviceName` and `udid` and the friendly name only in `deviceModel`, while iOS reports a friendly `deviceName` with `udid` separate.

  Because the field is derived in the exporter from capabilities every adapter already sends, Selenium, Nightwatch and the Python adapter gain it with no adapter-side change. The viewport read is per-adapter and remains done only in the WDIO service; Selenium and Nightwatch set no viewport at all today, desktop or native, so their zips still take the exporter's fallback.

  The Metadata tab shows it as a `Device` row (`iPhone 17 (ios 18.1)`), which is all that reads it for now; #347 is the consumer this unblocks, and is what will shape and label the player's frame.

  Note on units, for anything tempted to size a captured image by this viewport: don't. It disagrees with the screenshot on both platforms — Android reports the window without the navigation bar (1080x2219 against a 1080x2400 shot) and iOS reports points rather than pixels (390x844 against 1170x2532). Fit by the image's own decoded dimensions.

### Patch Changes

- 04c7441: Give a direct `addValue` its own action row. It was excluded from the trace action vocabulary on the grounds that WDIO fires it inside `setValue`, where mapping it would double-count — but that assumed it only ever appears nested. A direct `addValue`, which is idiomatic on Appium, produced no action at all: the typing step was simply missing from the trace, and a spec doing click → `addValue` → `getText` exported two rows instead of three.

  The double-count the exclusion guarded against cannot happen. The service logs a command only when it matches the top of its own command stack, and that stack is pushed for top-level user commands alone — so the nested `addValue` never reaches the command log to be mapped. Neither the Selenium nor the Nightwatch adapter emits a command by that name at all; `addValue` is WDIO's, and Selenium's equivalent `sendKeys` appends too and has always mapped to a fill. It renders the same way.

  `clearValue` stays excluded: it has the same nesting story but no direct use that currently goes unrecorded.

- 9ad41c3: Stop the WDIO service deadlocking a mobile-web Appium session. `beforeCommand` issues its probes — the collector drain and the per-action snapshot's two scripts plus `url`/`title` — from inside the hook wrapping the command it is observing. Desktop chromedriver tolerates that re-entrancy; Appium serialises per session, so each probe enqueued behind the command it was meant to observe and neither resolved. Measured on an emulator: a two-command mobile-web spec passes in 1.6 s without the service and took 6 m 13 s of timeouts with it, every command at the WDIO timeout, with Chrome still on its new-tab page.

  The probes now go straight to the driver's HTTP endpoint for a session whose driver serialises, which is the only escape that does not change the ordering guarantee the pre-action snapshot depends on — the alternative, not awaiting in the hook, trades "state BEFORE this action executes" for every adapter and platform.

  The transport moved to `core` rather than being copied: Nightwatch has needed exactly this since its own command queue posed the same problem, and its `helpers/webdriverHttp.ts` now delegates to it, keeping only the part that is genuinely framework-specific — walking Nightwatch's internal config for the driver's host and port. Two things the Nightwatch version could not do are in the core one because the service needs them: https, and basic auth from the connection's `user`/`key`, since a cloud grid answers 401 without it and a probe that silently 401s reads as a capture gap rather than an error.

  Gated on `isAppiumSession`, not on being native. A native session skips these probes entirely, so the one that needed this is the mobile **web** session — it has a document and is driven through Appium. Desktop keeps `browser.*`, which carries WDIO's own retries and interceptors, because the re-entrancy is only fatal where the driver serialises. A session whose address is not knowable from the connection options also keeps the normal path: guessing localhost would aim a probe at whatever else is listening there.

- 34199c8: Find the collector bundle whether the package resolved to its build or its source. `loadCollectorSource` resolved `@wdio/devtools-script` and then read `script.js` from **that entry's directory**, which only holds when the entry is the built one. The repo tsconfig maps the package to `packages/script/src/index.ts`, and every resolver honouring those paths lands there instead — `tsx` and `ts-node` among them, which is how `wdio run <conf>.ts` loads a config. The read then ENOENTs on `packages/script/src/script.js`.

  Nothing failed loudly, which is why this survived: every caller treats an injection failure as a warning, so the run continued and lost its DOM capture. Surfaced as `Collector re-injection failed: ENOENT … packages/script/src/script.js` on a mobile-web Appium run, and reproduced in three lines against a plain `tsx` entry point, so it was never mobile-specific — any TS-config-driven run was affected.

  The bundle is now looked for beside the entry _and_ at `../dist/script.js`, and a genuine miss reports every path it tried instead of only the last.

- a56c36e: Capture a hybrid app's webview half as a page, and frame a mobile capture as a device in the trace player as well as live.

  **Following the context.** Document availability was answered from the startup capabilities and never revisited, so a session that switched into a webview was still treated as native: the collector injection, the DOM drain and the `__wdioSnapMark` tag (since removed — trace mode now takes one capture per action) stayed skipped, and its per-action snapshot read a real HTML document through the page-source XML reader. `sessionHasDocument(capabilities, context)` in shared is now the question a capture guard asks; `isNativeAppSession` remains the capability-level answer for what genuinely cannot change. Anything that is not Appium's `NATIVE_APP` counts as a webview, because the `WEBVIEW_` prefix is a convention and a driver naming its webview otherwise would have its capture skipped. Following it costs no round trip: `switchContext` carries the context it moves to in its own arguments, and a switch that failed is ignored.

  Verified on a real hybrid app (Appium's ApiDemos on an Android emulator): the webview action is exported with a page snapshot — `[Page: I am a page title — file:///android_asset/html/index.html]`, a heading, a link and a working locator — where the native actions on either side stay `[android] hierarchy FrameLayout…`.

  **Per-action snapshots are skipped where Appium has a document to probe, and nowhere else.** They are issued from inside the command hook, and Appium serialises a probe behind the command it is observing: a hybrid trace run measured the DIRECT transport timing out exactly as `browser.execute` had, so the serialisation is Appium's own and going round the client cannot escape it. That run spent 2m6s hitting timeouts where the same spec takes 34s untouched.

  The IN-PAGE probes are what hang, though, so the gate asks whether a document is in play rather than whether the driver is Appium. A native session passes no `runScript` at all — page source and a screenshot only — and completes fine: measured on an Android emulator, 13.6s against 5.5s with the capture skipped, no timeout. Gating on the driver instead left every native trace with **one** snapshot for the whole run, the one taken at its end, so all eleven actions of a sample spec replayed the final frame; it now carries ten, one per action. Because the context answers the question, a hybrid app is judged by the half it is currently in: its webview actions are still skipped, and those are the ones that carry no per-action element data, accessibility tree or settle screenshot. Command rows and their screenshots, console, network and the archive itself are unaffected, as is every desktop session.

  **The device column now applies in both modes.** It was live-only, on the reasoning that the player's own layout worked — but the player had never actually rendered one: `#deviceCapture` requires a measurable image, and both of its sources read `command.screenshot`, which a trace's commands never carry. So a native trace was framed as a desktop browser. The player now falls back to the recorded viewport when there is no screenshot to measure — second, not first, because a native screenshot's pixels and its window size genuinely differ. In that layout the capture takes a full-height column with the action list and the dock stacked beside it, and the playback controls ride above the capture.

- 70f73a8: Make a live native mobile run visible on the dashboard. Three separate gaps left one looking empty, and each hid the next.

  **Early messages were discarded in silence.** A session's metadata and its first suites are published while the driver is still being created — against Appium that is ~11 s before the worker socket opens — and `sendUpstream` dropped anything sent before the socket was open. `metadata.type` gates the test-suite pane and `metadata.device` gates the mobile layout, so a live run showed neither the test tree nor the device frame and simply looked like nothing had been captured. Messages published while the socket is CONNECTING are now buffered and flushed in publication order on open; a socket that dies before ever opening reports and releases what it held rather than retaining a run's worth of payloads. The buffer is bounded.

  Drop reporting is re-entrancy guarded, because the fix uncovered a second trap: `patchConsole` forwards console output upstream, so an adapter's drop handler that logs re-enters `sendUpstream`, drops again and recurses until the stack blows — surfacing as `Maximum call stack size exceeded` raised inside the user's own spec, pointing nowhere near the capturer.

  **A native command carried no image.** The per-command screenshot was skipped for every Appium session. A native session has no DOM to replay and no per-action snapshot outside trace mode, so the player had nothing to show for any command and the device pane fell back to desktop browser chrome. Native sessions now take one in **live mode only** — trace mode already screenshots the same command through its pre-action capture, and two Appium round trips at ~1.2 s each is the cost #351 exists to remove. A mobile _browser_ session is unchanged: it replays from its mutation stream.

  **The capture had nowhere sensible to sit.** The trace player puts the dock beside the capture, which works when the whole window is the trace. A live dashboard has already spent its left edge on the suite tree, so a third column squeezed the dock into an unreadable strip and the tab row overflowed under the capture. Live mode now stacks the action list and the dock in one column beside a full-height capture, with both drag handles working and the collapse reversible.

- 01a068c: Let every adapter tell a native session from a browser one. Until now only the WDIO service could: the predicate read `browser.isMobile`/`isAndroid`/`isIOS`, which are WDIO runtime flags that Selenium's `WebDriver`, Nightwatch's `browser` and the Python driver do not have. So Selenium and Nightwatch ran their DOM drain, their collector injection and their page-script probes against a native app anyway — the same wasted round trips and `Method is not implemented` errors the service stopped emitting — and the Python adapter read `window.innerWidth` on a session with no window.

  The fact now has one reader, `isNativeAppSession` in shared, which asks the capabilities every adapter already publishes rather than a driver flag. It keys on whether the session named a browser, because a device alone does not answer the question — an Appium session driving Chrome or Safari runs on a phone and has a real page — and it reads both `platformName` and `browserName` one level into vendor options, since a device cloud commonly states them only inside its own bag.

  `SessionCapturerBase` exposes it as `isNativeAppSession`, resolved from the metadata the adapter has already set. That indirection is not decoration: Selenium's own `getCapabilities()` is async, and a guard cannot await it at the point it has to decide. Guards live inside the guarded method rather than at its call sites, which is what the service's own fix established — Selenium's drain has three call sites and Nightwatch's has four.

  Gated per adapter: Selenium's `captureTrace`, `injectScript`, `reinjectIfNavigated` and its performance read (whose 500 ms settle was being spent to reach a document that does not exist); Nightwatch's `captureTrace`, `injectScript`, `anchorAfterNavigation` — which polls the page for its own document identity — and its own performance read; Python's collector, its performance read and its viewport, which now measures the device window rather than asking a page that isn't there for `window.innerWidth`.

  The densest of these is the per-action snapshot, and all three adapters were paying it: two injected scripts plus `url` and `title`, on **every** action. Those four now drop out on a native session while the screenshot — the one probe a native app does serve — is still taken, so the trace keeps its per-action frames. Screenshots and `manage().logs()` are deliberately left alone too: Appium serves both, and logcat arrives through the second, so gating them would lose data rather than save a failed call.

  Two pre-existing bugs fell out of the work, both from the same root: Selenium published its capabilities as selenium-webdriver's `Capabilities` **instance**. That class keeps its data in a private Map and exposes `serialize` only under a Symbol, so the string-keyed `serialize?.()` the adapter called returned `undefined` and the instance reached the dashboard as `{"map_":{}}`. Every Selenium trace therefore carried no `device` and a guessed browser name, and the dashboard's capabilities pane was empty. It is now flattened through the class's own `keys()`/`get()` — which is also what makes the new guards work at all, since they read that bag. The test stub that hid this had a string-keyed `serialize()` no real driver has ever had.

  Reading the device out of vendor options fixes the same field for a cloud session, which previously read as desktop and reached the player framed as a browser window rather than a phone.

  The player's whole mobile layout was also still WDIO-only, in live mode. It gates on `metadata.device`, and only the WDIO service derives one before sending — Selenium, Nightwatch and Python send capabilities alone. So a phone run on those adapters arrived as a desktop session and got the desktop layout, even though the same run's _trace_ was framed correctly, because the exporter derives the device on the way into the zip. The app now derives it from the capabilities when the adapter sent none: one place rather than four — the single ingestion point every live message passes through. A device the adapter did send wins. Live mode only: a trace's device is already derived by the exporter on the way into the zip.

  Not included: a native session still gets no accessibility tree, because deriving one from page source is a capture _feature_ the WDIO service has and the other three do not. Selenium and Nightwatch also still publish no viewport at all, so their traces — desktop ones included — are framed at the reader's 1280x720 fallback. Both are tracked separately.

- b7b75e4: Stop draining a page that does not exist, and stop treating a phone's browser as one. `SessionCapturer.captureTrace` reads the page-side collector through `browser.execute`, and a native Appium session has no document to run it in — but only two of its four call sites asked whether the session was native. The other two, the drain before a page-transition command and the final drain at teardown, went to the device anyway. Measured on a Pixel 7: five failed round trips per run, each printing `Failed to capture trace: WebDriverError: Method is not implemented` at ERROR in the user's output.

  The check now lives inside `captureTrace`, where the assumption it protects lives, so a call site cannot forget it — and the live-command drain's own copy is gone, leaving that predicate to decide only which commands warrant a drain.

  It also had to be a **narrower** check than the one the service had. The existing predicate is true for any Appium session, mobile browser included, because it ORs `isMobile` with `isAndroid` and `isIOS` — and only the first of those excludes a `chrome`/`safari`/`gecko`/`chromium` automationName, so the OR overrides WDIO's own mobile-web exclusion (measured on Appium Chrome capabilities: `isMobile` false, `isAndroid` true). An Appium session driving Chrome or Safari has a real page, so the two questions are split: `isAppiumSession` (the old predicate, renamed for what it actually answers) for anything needing WebDriver BiDi, which Appium does not serve, and `isNativeAppSession` for anything needing a document. The second keys on whether the capabilities name a browser at all, vendor bags included — WDIO reads `bstack:options.browserName` in the same function, so bags carrying it only there exist.

  Four page-side call sites move to the narrower predicate, and three of them were wrong for a mobile browser session before this change rather than because of it:

  - the drain itself, plus the drain-and-performance-read after a page-transition command. Its recovery injection is the only collector such a session ever gets, since the BiDi preload is skipped for every Appium session — so gating it on being mobile would have left it with no DOM capture at all.
  - the `__wdioSnapMark` document tag and the post-action settle that read it (both since removed — trace mode now takes one capture per action and settles only after the last one, via `settleAfterLastAction`). They had to move together at the time: split across the two predicates, a session tagged a document nothing settled on, and its post-action screenshot came from the page it navigated away from.
  - the per-action snapshot strategy, which fed a chromedriver session's HTML through the page-source XML parser and produced a snapshot with no elements, no a11y tree, no url and no title.
  - the viewport read. Documented as metadata-only, but the player sizes the DOM-replay iframe from it, so it is load-bearing wherever there is DOM to replay — and the driver window it was reading includes browser chrome and carries a hardcoded scale of 1.

  Deliberately left on the broader predicate: the BiDi preload injection, which is the right question there, and the per-command and per-assertion screenshots, which a mobile browser session also does not get. Those cost no failed round trips and print no errors, so they are a separate gap rather than part of this one.

  Residual: a hybrid app switched into a webview context does have a document, and no capability can say so — that is a runtime fact only `getContext()` knows.

- afc07ca: Take one DOM capture per action again. Trace mode had grown a second, eager post-action capture beside the pre-action one, with a `readyState` poll and a 250 ms pause on top to hide the fact that the eager one lands while the screen is still moving — so every action paid two captures, and on a native Appium session each capture is two serial round trips. Measured on the native example spec: 15 screenshots and 15 page-source reads against 8 and 8, and a 14.0–14.7 s test against 11.4 s, with the captured frames equivalent.

  The pre-action capture is the one that was right: taken before the command is issued, it is the moment the driver is guaranteed idle, so an action's result is the next action's "before". Only the last action has no successor to hand its result to, so a settle survives in exactly that one place, and it is gated rather than timed — no navigation, no wait. The eager capture, the poll that patched it and the document tag it was built on are deleted. Two related fixes ride along: a row with no capture of its own now replays the latest state at or before it rather than the nearest in absolute distance, which could hand it its successor's; and the screencast poll keeps at most one screenshot outstanding, so it cannot queue ahead of the test's own commands on a serialised driver.

- 70f73a8: Record a passing `.not.*` assertion as passed. Every negated matcher that succeeded was rendered as a failed action row and collected into the Errors tab, inside a test the runner itself reported green — so a clean run showed a red row and an error it had not produced.

  expect-webdriverio hands `afterAssertion` the **raw** matcher result: jest's convention is that `pass` answers the _positive_ assertion and the framework inverts it for `.not`, so a passing `.not.toBeDisplayed()` arrives as `pass: false`. Nothing in the hook's parameters carries `isNot` — it lives on the matcher's own `this` — which leaves the formatted message as the only carrier that reaches an adapter.

  Both signals are read off the generated **diff block**, never the prose. The first line is `Expect ${subject} ${not}to …` and a subject is user-controlled, so scanning it let a selector or an expected value containing "not to" reverse a positive assertion's outcome. A matcher that takes a value labels the diff `Expected [not]` when negated; the `.be` family renders no such label (`enhanceErrorBe` passes `useNotInLabel: false`) and encodes the negation in the generated expected value instead, which is trusted only when the user supplied none — `toHaveText('not foo')` prints the same shape.

  A caller that already knows the outcome, such as the synthesized row for a matcher that hard-threw, skips the inversion entirely rather than having a decided failure re-read from its message.

  Not mobile-specific: this affected every `.not.*` matcher on every run.

- 92af76f: Publish the viewport from every adapter. Selenium and Nightwatch published none at all, so `trace.metadata.viewport` was absent for every trace either produced and the exporter fell back to a hard-coded 1280x720 in three places. That fallback is what the player lays the DOM-replay iframe out at, so **every** Selenium and Nightwatch trace was replayed at 1280x720 regardless of the window the run actually used. Not a mobile problem: a desktop run at 2560x1440 was framed just as wrongly, which is presumably why it went unnoticed — the proportions are plausible.

  The read has one home now, `resolveViewport` in `core`, because all three JS adapters need it. Two probes, only one of which exists at a time: a page measures itself through `visualViewport` — the only read carrying the real scale and offsets — and a native app has no page to ask, so the device's own window is the only answer. `isNativeAppSession` settles which, so the branch was already decided.

  Each adapter supplies its own probes, and the care is in how: Selenium reads through the **unpatched** `getDriverOriginals()` and Nightwatch over its raw WebDriver transport, because both implement these as ordinary commands — through the patched path every run would open with an `executeScript` or `getWindowRect` row of our own making, and Nightwatch's would additionally sit behind the command in flight on its own queue.

  The script reads the `visualViewport` fields one by one rather than returning the object: it is a host object, and a driver that serializes it structurally hands back `{}`, which would read as a successful empty measurement rather than a failed one. A read that answers nothing usable omits the viewport rather than publishing a zero-sized one, and a failure degrades to no viewport rather than failing the session.

  The Python adapter already published one, but only `width`/`height` from `innerWidth`/`innerHeight`, so it lost the scale and offsets the shared `Viewport` declares; it now takes the same `visualViewport` read as the others.

  Also corrects the claim, in the comment that survived, that this field is metadata only. It is load-bearing geometry wherever there is a DOM to replay.

- afc07ca: Stop a screencast session outliving the recording it was armed for. A `stop()` arriving while the CDP handshake was still in flight returned early — the recording flag it checks is only set once the handshake finishes — so the session, its frame listener and the browser-side screencast stream stayed live after teardown (the late frames themselves were moot: every adapter builds a fresh recorder per session). `start()` and `stop()` are now serialised, so a stop always runs against a start that has finished arming and tears down what that start armed.

  The visible consequence of the fix: `stop()` now waits for an in-flight handshake rather than returning immediately — so every driver primitive that handshake awaits is ceilinged. An unbounded one (the service's `getPuppeteer()`/`pages()`/`createCDPSession()`/`Page.startScreencast` and the `session.detach()` its timeout path takes, the polling path's first screenshot, Selenium's `createCDPConnection`) would have parked teardown behind a driver that never answers, turning a leaked session into a hung test run. On the ceiling the handshake gives up and the recorder falls back to polling, or reports the screencast unavailable when polling was what wedged.

  Nothing is claimed until the handshake has answered, which is what keeps the ceiling safe: a `Page.startScreencast` that times out leaves no session, no frame listener and no stream behind for teardown to find — and a CDP session or connection that completes after the ceiling is detached (or, for Selenium, has its socket closed) when it lands, so no orphan outlives the recording. Selenium's stop closes the socket its recording opened on the success path too: each `createCDPConnection` overwrites the driver's single connection slot and `quit()` closes only the current one, so every recording rotation on one driver would otherwise leak one live websocket for the session's life. The same ceiling covers the stop-side `Page.stopScreencast` send, so a wedged stop cannot block the next recording either.

- Updated dependencies [1e4a434]
- Updated dependencies [f8f6ffd]
- Updated dependencies [993cb61]
- Updated dependencies [afc07ca]
  - @wdio/devtools-backend@1.11.0
  - @wdio/devtools-script@1.7.3

## 10.9.1

### Patch Changes

- c8cf114: Pick up the merged dependency updates. `yazl` moves 2 to 3 (and `@types/yazl` with it), which is the library the trace zip is written with; `@wdio/reporter` and `@wdio/types` move 9.28.0 to 9.30.1 and `@wdio/logger` 9.18.0 to 9.29.1. These are runtime dependencies, so the published range only changes when the package is released.
- Updated dependencies [7fdbe55]
- Updated dependencies [f158645]
- Updated dependencies [c8cf114]
- Updated dependencies [4993f4a]
  - @wdio/devtools-backend@1.10.0
  - @wdio/devtools-script@1.7.2

## 10.9.0

### Minor Changes

- aeb3804: A trace records the same thing whichever runner produced it, and the player reads it back in that runner's own terms.

  **Locators you can paste into your own test.** The accessibility tree and element overlay used to hand back `a*=Logout` to everyone — WebdriverIO syntax, which Selenium's `By.css` and Nightwatch's `'css selector'` both reject. Each trace now carries its runner, and a captured locator is written in that runner's dialect: WebdriverIO keeps its text form, Selenium gets XPath, and Nightwatch prefers a native CSS locator (`button[type="submit"]`) because it is the one runner that reads a bare selector string under a default strategy. Where an XPath locator is genuinely the best available, the A11y panel names the call that resolves it. The player also resolves XPath now, so those rows draw their overlay boxes, and traces recorded before this still resolve their old locators.

  **Rows name the element they acted on.** Selenium consumes a locator at `findElement` and hands back an opaque handle, so its element rows reached the player with nothing to box or mark — no click points at all. Both Selenium and Nightwatch now carry the element's locator onto the row, including for assertions, which name no element of their own: a `node:assert` resolves its target from the value it was given, and a Nightwatch native assert reads it from the call. A page-level read records that its value belongs to no element, so a title assertion cannot inherit the box of an element that happens to read the same text. WebdriverIO stamps the element a command actually acted on rather than the last one resolved, which was wrong whenever two handles were resolved before either was used.

  **Every document instruments itself.** Selenium now registers its page collector at document start over BiDi, as the WebdriverIO and Nightwatch adapters already did, instead of appending a script after each navigation. On a fast two-page form that recovers input events that were being dropped while the collector came up, and anchors destination pages that previously lived and died unrecorded. Nightwatch re-establishes the same instrumentation when it replaces a session mid-run, which also restores network capture that was silently absent for every session after the first.

  **The action tree matches the run.** Nightwatch's `describe/it` interface showed one group for a whole module; each `it` is now its own group. A Cucumber scenario is named instead of showing a generated id, and nests under its feature. A group no longer repeats its parent's name. `traceGranularity: 'session'` covers a whole Nightwatch run rather than only its last browser session, and `'test'` remains the recommendation for Cucumber.

  **Live mode replays the right page.** The player bounded a row's DOM by the next row in arrival order, which is not the next row in time — a Nightwatch native assert, held back until its outcome is known, could bound a row that ran seconds later. Selenium additionally drained the page only at navigation in live mode, leaving nothing to replay between them. Both are fixed; trace-mode replay is unchanged.

  **Fewer swallowed failures.** A screenshot poll landing inside a click could make the click report success while doing nothing; the recorder now stands aside while an input command is in flight. A driver error is no longer mistaken for a probe result, which could put an error object into a screencast frame and lose the run's entire trace at export. A Nightwatch wait that times out produces a row, so the failure appears in the timeline and the Errors tab rather than only in console text, and Cucumber assertions carry a real pass/fail instead of rendering neutral.

### Patch Changes

- acc22dc: Correctness pass over the dashboard and trace player, driven by a new component-test suite that ran the UI in a real browser for the first time.

  - **DOM replay** now reproduces what the page actually did: a boolean attribute is replayed by presence rather than by value (`checked="false"` no longer replays as checked, and a `disabled="false"` the page set stays disabled), an attribute the page removed replays as removed instead of being recreated empty, a removed `value` empties a field that was never typed into while keeping text that was, and a text-only DOM change is captured and replayed at all.
  - **Trace slices keep their step names**: a per-test slice dropped the metadata its step titles lived under, so every Gherkin step rendered as `stable-…:step:1` instead of its own text.
  - **Network panel**: resource-type dots are coloured for a reconstructed trace, whose HAR reports no MIME type; a request that failed at the transport level reads `ERR` in both the list and the detail card rather than the dash that means "still in flight"; capture, wire and UI now share one request-type vocabulary.
  - **Errors panel** no longer mangles assertion failures — each row is headed by what failed, a multi-line failure stays inside its own bullet, and one failure site is resolved per step.
  - **Compare tab** appears only for the selected test, is windowed to that test's own uid, and keeps its toolbar on one line.
  - **Run state survives a run's worker sockets**, so Preserve & Rerun no longer 409s on every spec but the last, and a dashboard opened mid-run replays the whole run instead of the current spec. Rerun filters also match the runner's own full-title form, so a rerun no longer reports the test as skipped.
  - **Sidebar**: a running test can be stopped, a suite carries no verdict until one of its children settles, a Run All refusal is judged against `canRunAll` and says why, and the selection feeds the selected-test context.
  - **Player**: listeners are torn down on disconnect, the viewport is shown, and the theme is honoured per instance.
  - **Capture**: DOM capture recovers on a document that missed script injection, and Nightwatch cucumber runs now produce traces with native assertions captured.
  - **Empty panels** explain why they are empty instead of drawing a loading skeleton forever.

- Updated dependencies [aeb3804]
- Updated dependencies [acc22dc]
  - @wdio/devtools-backend@1.9.1
  - @wdio/devtools-script@1.7.1
  - @wdio/elements@1.1.2

## 10.8.0

### Minor Changes

- b28de26: Trace mode: a portable `trace.zip` artifact and first-party `show-trace` player, at parity across WebdriverIO, Selenium, and Nightwatch.

  - **Trace mode** (`mode: 'trace'`) writes a portable artifact under `test-results/` with no dashboard window — `traceFormat` (`zip` | `ndjson-directory`), `traceGranularity` (`session` | `spec` | `test`), and retry-aware `tracePolicy` retention.
  - **Trace player** (`show-trace`): DOM time-travel replayed from the mutation stream, an A11y tab and pick-locator element overlay, a Transcript tab with Copy-for-LLM, Errors/Console/Network/Source panels, and a scrubbable filmstrip timeline.
  - **Per-test artifacts**: `screenshot` and `video` at `traceGranularity: 'test'`, a dense `filmstrip` into the trace, an `emitArtifactsManifest` index for CI, and inline Allure attachment (WebdriverIO + Selenium).
  - **Assertion capture** (`captureAssertions`, on by default): `node:assert` and framework matchers render as trace action rows.

  The trace format and player are identical across all three adapters; capture completeness varies per adapter (see the cross-framework support docs).

### Patch Changes

- Updated dependencies [b28de26]
  - @wdio/devtools-backend@1.9.0
  - @wdio/devtools-script@1.7.0

## 10.7.1

### Patch Changes

- 64d54a9: - Bump @wdio/devtools-core to 1.0.1
- Updated dependencies [64d54a9]
  - @wdio/elements@1.1.1

## 10.7.0

### Minor Changes

- e1e859b: ### 🚀 Features

  - **`getSnapshot()`** — single call for web and mobile that returns an AI-readable text tree with embedded `e1`, `e2`, … virtual element IDs plus an elements map for direct selector resolution. No post-processing required.
  - **`browser.getSnapshot()`** — WDIO runtime accessor registered by `@wdio/devtools-service` in the `before` hook, calling `getSnapshot()` directly with zero trace-mode overhead (no screenshot round-trip, no page-settling).

  ### 🛠 Core additions (`@wdio/devtools-core` — private)
  - `buildSnapshot()` — platform-agnostic formatter converting flat `SnapshotNode[]` into text + elements map.
  - `accessibilityNodesToSnapshotNodes()` — web adapter from `AccessibilityNode[]`.
  - `jsonElementToSnapshotNodes()` — mobile adapter from `JSONElement` tree.
  - `isStatictextEchoedByParent()` — shared statictext echo-suppression helper.
  - New types: `SnapshotNode`, `SnapshotElement` (with `qualifiedSelector` for `.instance(N)` disambiguation), `SnapshotResult`.
  - `tagName` field on internal `MobileFlatNode`.

- 66309cf: Add the trace player. `show-trace <trace.zip>` reconstructs a recorded trace and plays it back in the dashboard with a timeline dock, filmstrip, interactive network panel, and keyboard navigation. In trace mode the adapters export a `trace.zip`; the backend reconstructs it and serves it to the player.

### Patch Changes

- Updated dependencies [e1e859b]
- Updated dependencies [66309cf]
  - @wdio/elements@1.1.0
  - @wdio/devtools-backend@1.8.0

## 10.6.1

### Patch Changes

- 93d3851: ### 🚀 Features

  - **Dashboard UI redesign**: port the entire dashboard to the new design mockup — sidebar, header, tabs, and workbench layout align with the updated visual system; theme-adaptive light mode with a segmented toggle.
  - **Timeline & action rail**: new timeline chips, connector rail, and active-row highlighting; action durations color-coded by per-step heat with consistent timing; rail extends across all actions.
  - **Sidebar filtering**: status chips in the sidebar now act as the single-select test filter.
  - **Screencast scrubber**: a scrubber with action markers synced to screencast playback; clicking an action seeks the screencast to that moment.
  - **Network panel redesign**: new layout for the Network tab; added a waterfall view for request timing.
  - **Metadata tab redesign**: collapsible cards replace the flat metadata layout.
  - **Console & Log redesign**: updated layout for the Console and Log tabs; console level filters consolidated into the filter module.
  - **Source panel redesign**: file switcher with call-site context replaces the flat source view.
  - **Compare tab redesign**: updated to match the new design mockup with aligned status markers.
  - **iframe URL mapping**: page URLs now resolve correctly for iframe-hosted pages, and the browser preview frame stays stable across Snapshot/Screencast tabs.

  ### 🐛 Fixes
  - **Baseline command attribution**: assertion commands issued by the framework are now kept with the test that ran them, and preserved baseline commands are attributed by source location.
  - **Automation infobar**: the "Chrome is being controlled by automated test software" infobar is hidden on the dashboard window (service and nightwatch adapters).
  - **Layout polish**: resize-divider line now aligns with the pane boundary; sidebar test-row content and selected-row highlight are evenly spaced.

  ### ⚡ Improvements
  - **Nightwatch PerfLog parsing**: waterfall timing data is now extracted from CDP performance logs for the Network waterfall view.
  - **Console filter consolidation**: console level filters moved to the shared filter module; dead code removed.

- cf011cb: ### ⚡ Improvements
  - Add spec-level trace granularity (`TraceGranularity: 'session' | 'spec'`) to all adapters
    - `spec` mode writes one trace per spec file, keyed on filename
    - Actions within each test are wrapped in `Tracing.tracingGroup` spans for proper nesting in trace viewers
    - Fix `lastSelector` bleed-through between consecutive tests
    - Annotate tracing spans with `it()` test names
- Updated dependencies [93d3851]
  - @wdio/devtools-backend@1.7.0
