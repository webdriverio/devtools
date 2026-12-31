# @wdio/nightwatch-devtools

## 2.5.0

### Minor Changes

- efe185b: Let an AI use the live dashboard with `mcp: true` in the devtools options. In live mode the dashboard then answers MCP: an AI client sees the run so far and each test's actions, errors, console, network, page and source, and can Rerun, Run All, Preserve & Rerun with network replay, Compare and Stop, as the dashboard's buttons do. Add it to the AI client once with `npx -y -p @wdio/devtools-backend devtools-mcp` (`claude mcp add wdio-devtools -- npx -y -p @wdio/devtools-backend devtools-mcp` in Claude Code), which finds the running dashboard on whatever port it took through a record the dashboard keeps under `~/.wdio-devtools/live`; a client configured by URL uses `http://localhost:<port>/mcp`. The run prints both. With several dashboards running, no tool answers from any until you pick one: the AI lists each with its port, framework, project folder, start time and first tests, and `live_select` answers from the one you chose until you ask to switch. The AI never connects as a dashboard, so it neither starts nor ends the run, and a page in the browser cannot call the tools.

### Patch Changes

- 9353cef: Keep the level of a console error or warning that WebDriver BiDi reports. BiDi names its levels `error` and `warn`, which the level mapping did not know, so the Selenium and Nightwatch adapters recorded every BiDi console error and warning as `log`: the dashboard's Console tab showed them as plain lines, and the Errors tab, a trace's error count and the trace query tools left them out.
- e154a00: A trace now holds Nightwatch's negated assertions, such as `assert.not.visible('#banner')` and `verify.not.selected('#terms')`. The dashboard listed them, but the trace left them out.
- 917491a: The page's accessibility tree no longer gives an input whose `type` is named like a built-in object property, such as `__proto__`, a role it does not have: it is a textbox, as any other unknown type is. The tree used to show it as `[object Object]`.
- bbefafe: Make screencast videos with ffmpeg 9, which removed the `-vsync` option the encoder passed. When ffmpeg is installed but fails, the warning now gives ffmpeg's own error instead of saying the binary is missing.
- 9d2367e: List the response headers and the type of a `fetch` whose body the page never reads. Some Chrome versions report no end for such a request, and its row then carried the status alone.
- Updated dependencies [bf2e9f8]
- Updated dependencies [efe185b]
- Updated dependencies [9345d3e]
- Updated dependencies [917491a]
- Updated dependencies [0144ebf]
  - @wdio/devtools-backend@2.5.0

## 2.4.1

### Patch Changes

- d23d56c: Trace mode with `traceGranularity: 'test'` or `'spec'` now frees what each written trace captured instead of keeping it until the session ends. A long run used to grow memory with every action, by about 115 KB per action on a simple page, until the process ran out of memory; it now holds about two traces' worth. `traceGranularity: 'session'` still holds the whole session until it ends.
- ebee8cb: A Nightwatch run in live mode starts its first test as soon as the backend is up, about 10 seconds sooner. It no longer waits a fixed 10 seconds for the dashboard window: the window opens alongside the tests and the backend replays to it what the run sent before it connected, as the WebdriverIO service already does.
- f728679: A test run's connection to the DevTools backend is retried when an attempt fails before it ever opened: up to four more attempts, 250 ms apart. Before, one refused attempt lost the whole run's capture in live mode, and the Selenium adapter then waited its full 12 seconds for a dashboard signal that could never arrive. Messages the run publishes while a retry is pending are held and sent once it connects.

  The error logged when connecting fails now names the cause, for example `connect ECONNREFUSED ::1:3000; connect ECONNREFUSED 127.0.0.1:3000`, where it used to end in an empty message.

- Updated dependencies [28a038b]
- Updated dependencies [7bc8df8]
  - @wdio/devtools-backend@2.4.1

## 2.4.0

### Minor Changes

- 4a9c4e8: Replay network now replays in the recorded order on Selenium and Nightwatch too, when the preserved run recorded it (`recordOrder: true`). Before each test command, the `fetch` / XHR answers, timers, animation frames and clicks the failed run's page saw before that command are released one at a time in that order, so a failure caused by the order its page saw things in fails on every replay. Selenium releases them just before the command's first request to the driver, Nightwatch in its command queue just before the command runs; a wait also releases what the page saw while it waited. New `pnpm demo:selenium:race` and `pnpm demo:nightwatch:race` examples run the race test on each. With `recordOrder`, a command's row now starts once its place in the page's order is taken, and a retried or polled row keeps its first attempt's place along with its start, so Compare places each answer on the same side of a step in the recorded run and in its replay. A Selenium command that waits on the page (a `driver.wait` poll, or a lookup under an implicit wait) also records where the page was when it returned, and its replay releases what the page saw while it ran only up to there.
- 31c4697: With WebDriver BiDi attached, a page load or form submit's row in the Network tab and the trace now carries the HTML the browser was answered with. BiDi's network events never include a body, so each adapter registers a BiDi data collector when it attaches (and again after `reloadSession` in WebdriverIO) and reads each page's response from the browser with `network.getData`, up to 10 MiB per page. Only HTML pages served as UTF-8 are read: a redirect the browser followed, a PDF opened directly, a script, a stylesheet and an image are listed as before. A browser without data collectors (WebdriverIO before 10, or a driver that does not offer them) lists page loads without their HTML, as before. A page whose HTML cannot be read, because the browser refuses the read or does not answer within 5 s, keeps its row without the HTML, and the first such page in a session logs why.
- 55652e0: With `recordOrder` on, Selenium and Nightwatch now place each test command in the page's recorded event order, as the WebdriverIO service does: one page call just before the command runs reads how far the page had got, and the command's row carries it. Selenium reads it in front of the command's first request to the driver; Nightwatch reads it in its command queue, right before the command runs. Commands on an open alert are not placed, since a page call would dismiss the alert. With the option off, no page call is added.
- d23315c: With `recordOrder` on, a trace zip now carries the recorded page order as `trace.order` (one event per line), and each action placed in that order carries `pageSeq` on its `before` event, so a trace can later be replayed in the order it was recorded. Per-test and per-spec traces carry the events of their own window. The trace reader reads both back. Without `recordOrder`, trace zips are unchanged.
- acda19d: A new `recordOrder` option (default off) records the order in which each page saw its `fetch` and XHR answers, `setTimeout`, `setInterval` and `requestAnimationFrame` callbacks and input events, and keeps it with a preserved test, so a later rerun can replay that order. Each test command's row also says where it fell in that order (one extra page call per command). With the option off, nothing is recorded and no page call is added.
- be95aee: A replay keeps the server out of the run: a `fetch` or `XMLHttpRequest` the recording does not have never reaches it. The page refuses one whose method and path the preserved run never requested before it leaves, as a network error does, and a call beyond the ones the recording made to a URL is failed at the intercept. A request whose URL changes every run, such as a cache-busting or session query, still matches: when its exact URL misses, it takes the next recorded call to the same method and path. The backend serves every recorded request with the responses, and each replayed rerun's log ends with what it blocked. Page loads, scripts, stylesheets and images still reach the server. Driver-side network rows now carry the request's destination, which tells a `fetch` or `XMLHttpRequest` apart from a page's own resources whether or not its body was kept. Each replayed test's report lists what it blocked (`ReplayReport.blocked`), and Compare reads a replay that blocked requests as still following its recording, adding how many it blocked and the first.
- 175a429: Replay network says whether it followed the recording. Every replayed test reports how far it followed its recording (the recorded responses it served and any call that reached the server instead, whether its requests were intercepted at all, the recorded events it released in order and any it could not, the recorded commands it never reached, and, when the run recorded its order, whether the page matched the recorded page at every step), and Compare's reading under Latest run starts with it: "Replay followed the recording: …", or "Replay left the recording: …" with the first place it did not, and then no reading of the baseline. The page checks run on every ordered replay whose recording supports them; there is no separate strict mode or option to choose.
- 4ee3648: A rerun the dashboard starts with `replayFrom` serves the preserved run's recorded responses instead of reaching the server. Once the session's WebDriver BiDi channel is up, the adapter reads the responses from the backend and intercepts their URLs; from the first test's start, each request to a method and URL takes the recorded response with the same occurrence, and any request with none, or whose recorded response the browser refuses, goes to the server. A session without BiDi, or a backend that has nothing recorded, runs against the server as before. Every session in the run counts on the same recording, so a test that opens its own driver continues the suite's count. When the run ends, the WebdriverIO service removes the intercepts it added, so a browser session that outlives the run (watch mode, a kept rerun session) serves its next run from the server. In Chrome and Edge a recorded page load or form submit is not intercepted and reaches the server, since ChromeDriver cannot answer a page load held while a click or other WebDriver command waits for it; `fetch` and `XMLHttpRequest` calls are still served.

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
- 86ed7a0: With BiDi serving the session, a fetch or XHR the page makes is listed once and keeps its bodies. Its BiDi row now also carries the request and response bodies the page's own patch read. The WebdriverIO service and Nightwatch listed each fetch twice (a BiDi row without bodies beside the page's row), and Selenium kept only the BiDi row, so its fetch rows had no bodies in the Network tab or the trace. The page's XHR rows are now stamped when the request is sent rather than opened, which is when the browser starts it. A fetch called with a `Request` object is recorded with that request's method and headers, as fetch() sends it. A redirected fetch gives its request body to the row it was sent as and its response body to the row of the page it landed on, rather than listing the landed page's body on the 3xx row.
- 01d9640: An ordered replay no longer times out a Nightwatch element read (`getText`, `getAttribute` and the like) whose element only appears after a recorded answer. Nightwatch retries such a lookup inside its own transport, so the replay now releases what the recorded page saw while the read waited, up to where the recorded read returned, which recording now notes on the row. A recording made before this keeps its reads where they were.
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

- d877fc2: A command that is still running now shows in the Actions list. In WebdriverIO a page load or click (`url`, `navigateTo`, `click`, `elementClick`) appears the moment it starts, marked running, and turns into its finished row with its duration when it ends, so a test whose first page takes seconds to load no longer shows an empty list until it has. A wait's row, which every adapter already sends when the wait starts, is marked running the same way. The WebdriverIO launcher also opens the dashboard window alongside the first test instead of before it, so the tests no longer wait for the window's browser to start.
- f5eb5a0: A trace's accessibility snapshot escapes a quote or backslash inside an element's name or purpose, marking such a value with a leading backslash, so a name such as `Press "  →  next` no longer makes the A11y tab copy and highlight the wrong locator. Names with neither are written as before, and snapshots in traces written before this, backslashes included, still read as they did.
- bc00499: An ordered replay now checks a timer or animation frame it fires ahead of a click or typing command against the recording, as it checks every other event it releases, so a difference in what that event did is reported instead of passing as followed.
- 4aca90d: The trace player shows the response body of a fetch or XHR call captured in the page. The trace zip stored the body, but it wrote the row's mime type as empty, so the player treated the body as binary and left it out. The zip now takes the mime type from the response's `content-type` header, and the player reads it from there for zips written before this fix.
- ced0b70: A trace zip keeps why the browser gave up on a request. A request answered and then cancelled, such as a 404 script Chrome stops loading or a response cancelled mid-download, keeps the status it was answered with, so its error is what marks it failed. The zip now stores that error beside the status, and the trace player shows it. `wdio-otel` reports such a request as `http.request.failed`, whatever its status, with the error in `error.message`.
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

## 2.3.0

### Minor Changes

- 3b30a8b: The artifacts manifest format changed incompatibly. Artifact paths are relative to the manifest's directory (a path on another Windows drive stays absolute), and `tests[].specFile` is relative to the working directory when it lies under it. The manifest now carries `manifestVersion: 2`, so a reader can tell it from the older format. A script that read the absolute artifact path must resolve it against the manifest's directory.
- 3b30a8b: The artifacts manifest (`devtools-artifacts-<sessionId>.json`) now carries each test's start and end time and framework-reported duration, and the failure message of its final attempt, so reporters can build a per-test record without opening the trace zip. The WebdriverIO service writes Cucumber scenario durations from wall-clock time, since WDIO's Cucumber duration is only the nanoseconds field of the worst step.
- 5fa1424: `mode: 'telemetry'` runs Nightwatch tests without any DevTools output: no backend, no UI window, no per-action capture, screencast or trace zips. The run writes only the artifacts manifest, which records the run id and each attempt's trace id.
- 3b30a8b: The artifacts manifest now carries the run's `runId`, the parent trace context from `TRACEPARENT` when set, the browser name, version and platform, and an `attempts[]` list per test, with `final: true` on the attempt that decided the test. Each attempt entry holds a span id minted when the attempt starts, a trace id, and its own `error`. With a valid `TRACEPARENT`, every attempt carries the parent's trace id. Without one, every attempt of one test shares a trace id derived from the run id (`DEVTOOLS_RUN_ID`) and the test's uid, so a run id reused across runs puts the same test's attempts from those runs in one trace. Attempt numbers no longer repeat within a worker.
- c83d10f: Typed passwords and credentials are now redacted by default. Before a test types into an `<input type="password">` (WebdriverIO `setValue` / `addValue`, Selenium `sendKeys`, Nightwatch `setValue` / `setPassword` / `sendKeys` / `updateValue`), the adapter reads the field's type, one driver round trip capped at 2 s, and for a password field replaces the typed value with `••••`, a fixed placeholder that hides its length, in the row that types it and in everything sent or written after it: command rows, results and errors, `transcript.md`, console lines and captured stdout, network URLs, headers and bodies, the DOM and its mutations, the element and accessibility captures, the test source and the suite tree. The values of `Authorization`, `Proxy-Authorization`, `Cookie` and `Set-Cookie` in every network row and the trace's HAR are replaced too, keeping the header names, as are the cookie values a navigation row records and the `value` of every cookie a command returns. All of it follows `maskInputs`: `maskInputs: false` turns it off with the page masking.

  New `secrets` option for any other value, redacted from the start of the run:

  ```ts
  secrets: ["SuperSecretPassword!", { env: "LOGIN_PASSWORD" }];
  ```

  A string is the value; `{ env: 'NAME' }` reads it from that environment variable when the adapter starts. A value shorter than 4 characters, or an unset variable, is skipped, and one warning gives the count of skipped entries, never a value or a variable name. A value inside a longer string is replaced, as are its JSON-escaped, URL-encoded and form-encoded forms and a typing row with special keys such as Shift pressed between its parts; a per-spec or per-test archive written before a later test typed a password is rewritten without it at the end of the run; a prefix of a value is not, since the page already masks a password field's own keystrokes. A secret on a JavaScript runner's command line reaches the dashboard's Run-all and Rerun commands as `••••`; pass it through an environment variable. Not redacted: screenshots and the screencast (pixels), base64 data such as an image, keys sent with no target element, a value typed into a field that is not a password field unless it is listed, and frames a live dashboard received before the password was typed (the test source, the login page's text), an Allure attachment made before a later test typed it, a password written in pieces across string literals in the test source; see the README's "Secret redaction" section.

### Patch Changes

- a942123: Without a CDP screencast (Safari, Appium), the `filmstrip` recorder no longer queues its screenshots in front of the test. It skips a poll while a command or a per-action capture holds the driver (polling anyway once the newest frame is three intervals old, so the longest gap is about three intervals plus one screenshot, but never during a click, typing or a capture), keeps each per-action capture's screenshot as a filmstrip frame, and skips the poll that would only repeat it. The interval and the filmstrip default are unchanged, and Chrome's CDP push mode is untouched. With `DEVTOOLS_CAPTURE_TIMING=1`, the report adds a `filmstrip recorder` line: the screenshots the recorder took and their time, the polls it skipped and why, and the capture screenshots it kept as frames.

  A Nightwatch driver window opens only for input commands, commands the trace maps to an action, and known driver reads, so a command that never calls back from the driver, such as `browser.element()`, `actions()` or a custom command that never calls its `done` callback, no longer holds the poll for its full bound. The service's own injection calls, made when a session is re-armed after `reloadSession` or a context change, open no driver window either, so they no longer replace the window of the user command that ran alongside them.

- 3b30a8b: The artifacts manifest lists each Cucumber scenario once and no longer lists its steps as tests, and a scenario's entry now carries its attempt.
- 5fa1424: The ignored-options warning now names `emitArtifactsManifest` when the active mode ignores it.
- 8f55484: Native per-action snapshots generate element locators once instead of twice: the element list reuses the locators already built for the visible elements. In a local benchmark on an 846 KB page source, a capture's locator work dropped from 3.2 s to 0.8 s. A name containing `&`, `<` or `"` is now recognised as unique again, so such an element keeps its accessibility-id locator instead of falling back to XPath. The element tree `@wdio/elements` returns now carries those locators, so a snapshot serialized from it reuses them, and two same-type elements with identical bounds no longer share one `.instance()` index. `minAttributeCount` no longer counts the internal `_`-prefixed attributes the tree carries.
- aecb49d: Capture the element list and accessibility tree per action on native Appium sessions. In trace mode each action of a native app now reads the app's page source beside its screenshot, as the WebdriverIO service does, so a native trace carries element data, locators and the A11y tab instead of a screenshot alone. The page source is the costly part of a native capture, most of it on iOS, and it shows as the `pageSource` probe in the `DEVTOOLS_CAPTURE_TIMING=1` report, which now marks these captures native.
- 22f20aa: Show how long a native assertion waited. Under the BDD interface, where Nightwatch reports no per-assertion window, an assertion's row now ends when the assertion settled, or after the wait its failure message names, instead of lasting 1 ms at the moment it was queued.
- 2312829: The npm description and keywords of each adapter and the backend now say what it is for: debugging tests in that framework, with a live dashboard and replayable trace files. The repository link of the service, backend, app and script packages now points at the folder each one lives in, so npm's link to the source no longer leads to a missing page.
- 3b30a8b: A retried test's per-test screenshot is kept per attempt. Each attempt's file and manifest entry carry the attempt, so a retry no longer overwrites the earlier attempt's screenshot.
- 785a5ca: On Chrome 156 and 157, a capture call that never answers no longer hangs the test. Those versions never answer a WebDriver BiDi command for a tab opened by `window.open()` (crbug 571161446, fixed in Chrome 158.0.8106.0). On those two versions, outside Appium, the BiDi preload registration and the console and network subscriptions give up after 10 s and the session falls back to per-document injection and the page's own console and network; a registration that answers later is removed again and registers nothing. In the WebdriverIO and Selenium adapters, a collector drain or injection gives up after 5 s and a screenshot, url or performance read after 4 s. A call that runs out is skipped and the test carries on, and the first one in a session logs a warning naming the bug. Capture keeps trying the popup, so while the test is on a hung popup each capture call aimed at it pays its ceiling. Every other browser, and every Appium session, waits on capture exactly as before. Popup flows need Chrome 155 or 158+ for full capture while the bug is live.
- 257e7fb: Secret redaction also replaces a secret's XML-escaped form, with `&`, `<`, `>` and `"` written as `&amp;`, `&lt;`, `&gt;` and `&quot;`, which is how a native app's page source carries a value in an attribute. `token&1234` in such a source is `token&amp;1234`, and was left in place before.
- 3974efe: A console line or network request sent while the adapter is still reading whether a typed field is a password is now held until that read settles (at most 2 s) and then sent with the password redacted. Before, a frame the typing itself set off could reach the live dashboard before the password was learned. A per-test archive rewritten at the end of the run now also redacts a stored body that is only a number, such as a numeric password.
- 1b40109: List each hop of a redirect chain as a network row of its own. A form submit that the server answers with a redirect now shows its `POST` with the 3xx status, then the page the browser loaded next, each with its own timing; before, the chain was one row showing only the page it landed on.
- 28e6bf8: Keep the time spent retrying on a command's row. A command that polled several times, folded into one row, now starts at its first poll instead of its last, and a WebdriverIO `expect` matcher's row starts when the matcher began, so its retrying (up to the default 10 s wait) shows on the row instead of as an empty gap before it.
- 68a8b2e: The published type declarations are now self-contained. They imported types from internal packages that are not published (the service through `../packages/...` paths outside the installed package, the others from `@wdio/devtools-shared`), so a consumer got `TS2307` with `skipLibCheck` off, and with it on the options inherited from the shared base were missing: a typed `ServiceOptions` rejected `mode`, `traceGranularity` and the other DevTools options as unknown properties. Those types are now declared in each package. The service ships one declaration file per entry (`index`, `types`, `launcher`) instead of one per source file.
- f3ba1f4: A typed value is now redacted when the adapter could not check whether its field is a password field: the field-type read failed, timed out, or, on Nightwatch, could not be issued because the field is located by neither CSS nor XPath or has no selector. Previously the value was left as typed and the password could reach the dashboard and the trace. The run logs one warning that names no value. Nightwatch's `setPassword` is now taken as a password without reading the field.
- 488f142: Pick up `ws` 8.23.0, a security fix: a peer that floods pings can no longer make the WebSocket server or client buffer pongs without bound.
- Updated dependencies [8f55484]
- Updated dependencies [2312829]
- Updated dependencies [257e7fb]
- Updated dependencies [c83d10f]
- Updated dependencies [3974efe]
- Updated dependencies [68a8b2e]
- Updated dependencies [488f142]
  - @wdio/devtools-backend@2.3.0
  - @wdio/devtools-script@1.9.1

## 2.2.0

### Minor Changes

- 09ddb75: Setting `DEVTOOLS_CAPTURE_TIMING=1` on a trace-mode run times every per-action capture. When the trace is written, the run prints a table with each probe's count, total, median, p95 and max (url, title, page source, accessibility tree, element list, screenshot, and the in-process step that builds the snapshot), plus how much of the run's wall time went to capturing. The raw records are appended to `capture-timing-<pid>.ndjson` beside the trace. Each record names the command and whether the capture was a wait's or a matcher's poll. The variable only measures: nothing is captured differently, and with it unset nothing is timed or written.
- 5ef8f48: Password fields are now masked in the replayed page by default, in live and trace mode alike. The collector replaces the value of every `<input type="password">` with `••••`, a fixed placeholder that hides its length, before it leaves the browser: the DOM anchor, the per-keystroke field-state records and `value` attribute mutations all carry the placeholder, and a field a show-password toggle turned into a text input stays masked. Other fields are recorded as typed, and command rows (the Actions list, the trace's action titles, `transcript.md`) keep the real typed text, password included.

  Two options control it: `maskSelectors: ['.account-number']` also masks the text, value and text-bearing attributes (`aria-label`, `title`, `alt`, `placeholder`) of every element a CSS selector matches in the replayed page (the A11y tab and the element list then name it `••••` and never locate it by its text), and `maskInputs: false` turns the password masking off. Masking only changes the replayed page: the typed password is still in its command row, and screenshots, console lines and request bodies are not masked; see the README's "Password masking" section.

- 671aa04: Trace mode now stores the stylesheets and fonts the page used, and the player replays them from the archive instead of the site under test, so a replayed page renders the same after the site changes, for a site the viewer cannot reach, and in the hosted player for an `http` site. The new `traceResources` option is `'styles'` by default and `'none'` to store nothing; images still load from the site. Each resource is read back by the page collector from the browser's HTTP cache (cross-origin only where the site allows CORS), stored once per archive by content hash and only when that archive's pages reference it, and capped at 1 MiB per resource and 8 MiB per archive. Those reads do not appear as network rows. Live mode is unchanged and reads nothing back.

### Patch Changes

- 0860e10: Trace mode no longer takes a page capture (screenshot plus page source, and DOM on web) for reads, waits and lookups such as `getText`, `isDisplayed`, `waitForDisplayed` or `findElement`. Those rows still appear in the trace and show the page as of the last command that took a capture (any command except reads, waits, lookups and asserts). Each capture costs a full page-source round trip, which on iOS is slow enough that a suite making a dozen interactions spent most of its time capturing reads: one reported run went from 3:10 to 7:10 in trace mode. The first traced command of each test is still captured even when it is a read, so a test that starts by reading has a frame to show (on Nightwatch's `describe`/`it` interface, the first of each module).

  Selenium and Nightwatch now capture every other command, including ones that can navigate but are not in the action map (`executeScript`, `actions`, Nightwatch `submitForm`), and take one more capture at a test's end when reads follow its last capture, so a click that returns before its navigation commits no longer leaves the reads showing the page it left. The WDIO service keeps its page-changing gate.

- e50c3b0: A trace zip stores each action screenshot once. The `frame-snapshot` event for an action used to carry its screenshot again as base64 inside the page it describes, beside the same screenshot under `resources/`; it now references that file through `resourceOverrides`, which a trace viewer resolves to the stored image. On a WebdriverIO cucumber example trace this takes the zip from 1.63 MB to 1.10 MB and `trace.trace` from 538 KB to 5 KB. The DevTools trace player reads such a zip as before.
- 771f3a9: Reject non-2xx WebDriver HTTP probe replies before they are treated as screenshot payloads, and ignore non-string screenshots across action snapshot capture, screencast polling, and trace export so a late screenshot after session teardown never aborts writing the trace zip.
- 730a86d: A trace's screenshots are named by their actual image format. A PNG capture used to be stored as `resources/<page>-<timestamp>.jpeg`, so a viewer that takes the content type from the file name served it as `image/jpeg`; it is now `.png`, and so is a PNG frame of the dense filmstrip. Traces written before this change still open.
- 7aa154b: The accessibility-tree and interactable-element scripts now share one copy of the accessible-name steps they had in common. Names, locators and every export are unchanged.
- 9b17206: Ship the `show-trace` bin the package has always declared. The file was never committed, so `npx show-trace <trace.zip>` failed in a project that installed only this adapter.
- Updated dependencies [e50c3b0]
- Updated dependencies [d0f8f2a]
- Updated dependencies [5ef8f48]
- Updated dependencies [0ae4f43]
- Updated dependencies [7781c2a]
- Updated dependencies [771f3a9]
- Updated dependencies [730a86d]
- Updated dependencies [7aa154b]
- Updated dependencies [671aa04]
- Updated dependencies [5b5d921]
- Updated dependencies [9b17206]
  - @wdio/devtools-backend@2.2.0
  - @wdio/devtools-script@1.9.0

## 2.1.0

### Minor Changes

- 97e099f: Require Node.js 22.23.4, 24.22.1, 26.12.1 or a later release of these lines. These are the first releases with the updated CA store for the eMudhra intermediate CA compromise ("ca-cert (eMudhra Intermediate CA Compromise) on 26.x, 24.x, 22.x" in the [October 2026 security releases](https://nodejs.org/en/blog/vulnerability/october-2026-security-releases)). Older versions trust intermediates whose private keys are public. `engines` only warns, except with Yarn 1 or `npm --engine-strict`.

### Patch Changes

- 7a2cac9: A `node:assert` row on a page-level value, such as `assert.notEqual(await driver.getTitle(), 'Welcome')`, names no element. It used to box an element whose earlier read returned the expected value.
- 2d83d68: A `node:assert` row only names an element read in the same test (or Cucumber scenario). An assertion in a later test, such as `assert.ok(true)`, no longer boxes an element an earlier test read the same value from. With the WebdriverIO service, a `browser.getTitle()` issued while one of the service's own title reads is still pending keeps its row in the Actions list.
- a12fcd9: A command's source location no longer points into the adapter's own sources when the run has source maps enabled (for example under `tsx`) inside the devtools workspace; it names the test file again. A command with no user call site now carries no `callSource` instead of the `unknown:0` placeholder, and a malformed stack frame can no longer throw out of call-site detection.
- 0b4c91e: A test file sitting directly inside a `node_modules` folder no longer gets its video and trace written next to it; output falls back to the config or working directory, as it already did for a test file deeper inside `node_modules`. Capabilities given as an array are no longer read as a native mobile session.
- 132a838: A navigation row's summary shows its load time in milliseconds to two decimals, such as `246.40 ms`. The full-precision timings stay in the row's performance data.
- b6bed61: A command row can now name the row whose execution issued it (`parentId`), and the dashboard and the trace player nest such rows under that row, collapsed by default and open when it failed or holds the selected row. Selecting a nested row replays its page exactly as a top-level row does. This is how a wait shows the commands its condition issued. A command that failed under a wait that then passed is a poll the wait retried past: it renders neutral, with its error as the row's tooltip, stays out of the Errors tab and is not written as a failed action in the trace. Under a wait that timed out, its commands keep their errors. A trace recorded without nested rows reads back unchanged.
- c535da2: A Nightwatch test that makes no Nightwatch assertion is reported as passed, and one with errors as failed.
- 1eb3c5a: On a session without BiDi that requests Chrome's performance log, the plugin reads that log over the WebDriver HTTP transport rather than with `browser.getLog`, so the read no longer joins Nightwatch's command queue and cannot make a test command such as `setValue` or `click` resolve before it has finished.

  Every read the plugin makes over that transport (the performance log, the collector drains, the snapshot probes and screenshots) now uses the connection Nightwatch itself is configured with: https when `webdriver.ssl` is set, or when it is unset and the port is 443, and basic auth from `webdriver.username` and `webdriver.access_key`. Against a remote grid on https or behind credentials, those reads previously went out as plain http without credentials and failed.

- 543d1b0: Stop the plugin from cutting a test's command short. Half a second after a navigation the plugin reads the page's performance timings, and it did so through Nightwatch's command queue, which attached the read to whichever command the test was running at the time and let that command's `await` return before the command had finished. A login that awaited `setValue` on the password field could then click submit while the password was still being typed. The read now goes to the driver directly.
- 5f5aaa7: A command's late screenshot now updates only that command's row. In Nightwatch, an assertion that finished in the same millisecond as the read before it could be overwritten by the read's screenshot, so the dashboard and the trace showed the read twice and lost the assertion. Every Nightwatch row now carries its own id, a retried command keeps the id of the row it replaces, and a screenshot that arrives after its row was retried is dropped. Row ids are also numbered apart per process in both adapters, so a rerun started from the dashboard, or a parallel worker, cannot update a row another process recorded.
- 4b2f233: Enable Run all for Nightwatch, which the dashboard disabled although the backend could already run the whole config. Run all now replays the selection the run was launched with (spec paths, `--tag`, `--group`, `--env` and the like) rather than every spec in the config, and a rerun in between does not narrow it.
- 75668b5: A `waitUntil` or `waitForElement*` is one row that shows as running while it waits, and the commands a `waitUntil` condition issues are nested under it, collapsed, in the live dashboard and the trace, with a wait inside a condition nested in turn. A timed-out `waitForElement*` row is marked failed while the test runs, not only in the trace.
- 2f7273e: Navigation rows carry their performance timings again. The script that reads them ran in the browser but never returned its result to the adapter, so every navigation row was left without load timings, cookies or document info.
- 0b6216a: The backend serves the page scripts that probe, inject and drain the DOM collector and read navigation timings at `/api/page-scripts`, so the Python adapter runs the same scripts as the JS adapters instead of its own copies. The Selenium and Nightwatch adapters now inject the collector with that same shared script.
- Updated dependencies [0b4c91e]
- Updated dependencies [b6bed61]
- Updated dependencies [4b2f233]
- Updated dependencies [97e099f]
- Updated dependencies [0b6216a]
  - @wdio/devtools-backend@2.1.0

## 2.0.0

### Major Changes

- 929f99b: The package requires Node 22.19 or newer and says so in `engines`. Its `webdriverio` and `@wdio/logger` dependencies move to the 10.x lines, which need that Node; Node 18 and 20 are past end of life and were not tested.

### Minor Changes

- 3cb81ac: Capture a native app's network in the Network tab through the appium-interceptor plugin, as the WebdriverIO service does. When the session's capabilities set `appium:intercept: true` and Appium runs with `--use-plugins=appium-interceptor`, each request the plugin's proxy recorded is listed with method, URL, status, headers and bodies, in live and trace mode, and lands in the per-test trace of the test that made it. A new session, including one that replaces the previous one mid-run, gets its own listener. Without the plugin the session runs as before and a warning is logged.
- 146e214: Capture network requests on browsers without WebDriver BiDi: Safari, and every session Appium serves. Network capture rode on BiDi (or, in Nightwatch, Chrome's performance log), so those sessions showed an empty Network tab. The injected page collector now also reads the document's Resource Timing buffer, which every browser keeps: the document, scripts, styles, images and fonts, each with its timing phases and size, and on Chromium its status. It reads the buffer at install, so loads made before the collector existed are included, then observes. The collector's existing `fetch`/`XMLHttpRequest` patch keeps supplying headers, status and bodies for the calls the page makes, and a request both saw is listed once.

  What Resource Timing cannot see is stated rather than left blank: the detail card of such a request names that this browser exposes no headers or body for it (and on Safari no status), a request with no status is coloured as unknown rather than as still in flight, the method column is a dash where the browser names none, and the trace's `trace.network` entry carries `_source: "resource-timing"` and the captured `_resourceType` so a reopened trace renders the same row rather than a failed request. When BiDi is serving a session, the Resource Timing rows are dropped at ingest, so Chrome sessions are unchanged. Serving means delivering, not subscribed: against Appium 3.7's XCUITest driver the BiDi inspectors attach and then send no event, so each adapter now counts BiDi as a source only once a network event has arrived (the Selenium adapter applies the same rule to its console gate). Nightwatch's performance log, which is read after the page is drained, now upgrades the page's row for each load in place with the headers and status it has, so a Chrome session lists each request once and a Safari or Appium session whose capabilities still name a performance log is not left with an empty tab. A native app session has no document and still has no network capture, because the driver exposes none. A mobile Chrome session, which opens on the browser's own new-tab page before the first navigation, no longer lists that page, and a second injection of the collector into a document keeps the first one instead of replacing it and dropping what it had buffered. A `driver.wait()` in a Selenium test now shows as the one command the test made rather than a row per poll. Safari delivers synthesized clicks only to its frontmost window and reports success either way, so once the live dashboard took the front every click reached nothing. The Selenium adapter now brings the session's own window forward before each element click, key input, clear or submit on Safari, and opens its dashboard behind it; the WDIO service, Nightwatch and Python bring Safari forward once after the session starts. The collector injected into a loaded page no longer waits for an animation frame before it starts listening, which on Safari under automation could be never, so a live run on Safari no longer replays an unchanging page with empty fields. On a browser without document-start injection (Safari, Appium), the Selenium adapter's navigation now resolves only once the collector is in the destination, so typing that follows a navigation is captured instead of racing the injection, and the collector's DOM anchor carries each form control's current value and checked state, so a form typed into before the collector arrived no longer replays empty.

### Patch Changes

- 16f95e1: Selenium and Nightwatch traces on Chrome listed every BiDi request twice, a pending row beside the completed one, because selenium-webdriver's network inspector delivers every network event to every subscriber. Each request is now one row, a redirect continues that row rather than adding one, and a request the browser gives up on is closed as a failure instead of staying pending.
- f6a9548: Trace mode no longer slows iOS native tests down the way it did. Each action's snapshot builds element locators from the app's page source, and every uniqueness check scanned the whole document, so the cost grew with the square of the screen's size: 23.5 s for one snapshot of a 750 KB iOS page source. The page source is now indexed once per snapshot, which brings the same snapshot to under 0.3 s with identical locators. Android, whose page sources are smaller and flatter, gains too but was far less affected.
- 07b6df2: A command that failed at the protocol level, such as a navigation the browser refused, now carries its error on its row, so it shows red in the actions list and in the Errors tab. Nightwatch reports that failure as `{status: -1, value: null, error}`, and the row was read from `value`, so it rendered as a success with no result.
- Updated dependencies [146e214]
- Updated dependencies [929f99b]
- Updated dependencies [86fb9c5]
  - @wdio/devtools-script@1.8.0
  - @wdio/devtools-backend@2.0.0

## 1.8.2

### Patch Changes

- 4bb034a: Open the dashboard window over WebDriver and stop requiring the `devtools` package. The plugin opened it with `automationProtocol: 'devtools'`, which loads the `devtools` package, so `devtools` `^8.42.0` was a peer and npm installed it and an old Puppeteer into every project. Without it the dashboard window did not open (`Couldn't find automation protocol "devtools"`). The window now opens through chromedriver, still without the "controlled by automated test software" bar, and `devtools` is no longer a peer.
- a4847ee: Build the dashboard with preact 11, which renders the DOM replay. Raise the `ws` floor to 8.22.0 for every adapter and the backend, and the service's `@babel/traverse` and `@babel/types` floors to 7.29.8. Babel stays on 7: Babel 8 requires Node 22.18 or newer, and the service runs inside WebdriverIO 9 projects that support Node 18.20 and up.
- 3fa708b: Stop pinning `chromedriver` as a dev dependency. A pinned driver rots against whatever Chrome a developer has installed, and pnpm puts the package's `node_modules/.bin` on `PATH`, where Selenium Manager finds it, prefers it over resolving one itself, and on a version mismatch only warns before returning it anyway. The adapters' examples then failed to start a session at all, against any Chrome whose major had moved on from the pin.

  With no driver on `PATH`, Selenium Manager resolves one matching the installed browser. Nightwatch needs no package either: its Chrome service builder reports `requiresDriverBinary: false` and passes an unset `server_path` through to that same resolver, and it declares `chromedriver` an optional peer. This is a development-only dependency, so nothing changes for consumers of either package.

- Updated dependencies [a4847ee]
- Updated dependencies [f49e9f4]
- Updated dependencies [dc2ae05]
- Updated dependencies [954faec]
  - @wdio/devtools-backend@1.11.2
  - @wdio/devtools-script@1.7.5

## 1.8.1

### Patch Changes

- 1b43bac: Add a mobile example per adapter — `pnpm demo:wdio:mobile`, `demo:selenium:mobile`, `demo:nightwatch:mobile`, `demo:python:mobile` — each honouring the same `DEVTOOLS_MODE=live|trace` switch the desktop demos already read.

  All four build the same capability bag — spelled per language, which is a duplication worth collapsing — so a difference in the dashboard between two adapters is a difference in the adapter rather than in the test. `examples/MOBILE.md` is the one place the prerequisites and switches are stated.

  The default target is the device's **own Clock app** (`com.google.android.deskclock`), which is what makes this landable at all: a native example previously needed an uploaded app and credentials in the environment, and that is the reason #354 closed without one. Nothing here needs an `.apk`. `APPIUM_APP` points it at a real app, and `DEVTOOLS_MOBILE=web` drives Chrome on the same device instead — worth running too, because a mobile browser session has a document and must keep every page-side call a native one skips.

  All four drive the same flow on the timer SETUP screen — clear the entry, key a duration on the keypad, read it back, correct it with backspace — and none of them starts a timer. A running timer survives the session and replaces that screen with its card, so a spec that starts one is re-runnable only if it also finishes. They avoid the preset chips for the same class of reason: those are recently-used-duration suggestions, absent on a freshly reset Clock, so a preset-based flow fails on any device without timer history. Verified on an Android 16 emulator with Clock 9.1, from a reset app; the Clock app updates independently of the Android version, so the resource-ids are re-read rather than assumed.

  Each one checks the toolchain before opening a session, through a shared `examples/mobile-preflight.cjs`, because none of the four frameworks reports a missing Appium in a way that names the cause: WDIO says "make sure browser driver is running", Nightwatch says it could not reach GeckoDriver, selenium-webdriver gives `ECONNREFUSED` and a stack trace. The check also distinguishes a missing Appium from a missing SDK from an emulator that is simply not started.

  Two framework details are worth recording, since both fail in ways that do not point at them. selenium-webdriver's `Builder.build()` throws unless `browserName` is a **string**, before it ever contacts the server, so a native session needs `browserName: ''` — which is the W3C signal for "no browser" anyway. And Nightwatch needs `selenium.use_appium`, not merely a `webdriver` block pointed at port 4723; without it it infers GeckoDriver, and even once connected it fills in `browserName: "firefox"` plus `moz:firefoxOptions` unless the capability is explicitly `null` — measured on the wire, and it made the adapters treat an app session as having a document.

  No adapter code changed: the dashboard already starts itself from `ensureBackendStarted()` and Python's `enable()`, so unlike the throwaway harnesses these replace, none of these examples needs a backend started by hand.

- Updated dependencies [bde7358]
- Updated dependencies [f2305b4]
  - @wdio/devtools-backend@1.11.1
  - @wdio/devtools-script@1.7.4

## 1.8.0

### Minor Changes

- f8f6ffd: Carry a native mobile session's viewport, capabilities and device into the trace. A native Appium session produced a zip claiming `viewport: 1280x720` and `browserName: chromium` — both the exporter's own fallbacks rather than anything measured. Three separate causes had to be fixed together, because none of them is useful alone.

  The values were never read: the WDIO service skipped its metadata send entirely for a native session, because it resolves the viewport from `window.visualViewport` and a native app has no DOM. It now reads the window off the driver instead (`getWindowSize`, measured at 1080x2219 on a Pixel 7 — the window minus the navigation bar), and degrades to no viewport rather than failing the session if that read is refused.

  Reading them would not have been enough: the capturer's `metadata` — the copy the exporter serializes — was only ever written by the page-side collector's payload, while `sendUpstream` merely transmits. A value resolved on the driver therefore reached a live dashboard and was dropped before the zip. `SessionCapturer.mergeMetadata` now stores as well as publishes, and merges rather than replaces so a later push naming only a url cannot wipe the device.

  And there was nowhere in the zip to put the device: `browserName` is normalized to `chromium` for android/iOS, `platform` names the HOST OS, and the reader rebuilt capabilities as `{ browserName }` alone, so the device survived only as prose inside `title` and every consumer re-derived "was this a phone?" from a heuristic. A `DeviceInfo` type and a single `deviceFromCapabilities` reader now live in shared, the zip states it as a `device` extension field on `context-options` (the same pattern the existing `runner` field uses), and the trace reader narrows it back in and puts the platform back onto the rebuilt capabilities. The naming order is what real hardware requires: `appium:deviceName` then `deviceModel` then `deviceName`, rejecting any candidate that merely repeats the udid — a device cloud reports an Android serial as both `deviceName` and `udid` and the friendly name only in `deviceModel`, while iOS reports a friendly `deviceName` with `udid` separate.

  Because the field is derived in the exporter from capabilities every adapter already sends, Selenium, Nightwatch and the Python adapter gain it with no adapter-side change. The viewport read is per-adapter and remains done only in the WDIO service; Selenium and Nightwatch set no viewport at all today, desktop or native, so their zips still take the exporter's fallback.

  The Metadata tab shows it as a `Device` row (`iPhone 17 (ios 18.1)`), which is all that reads it for now; #347 is the consumer this unblocks, and is what will shape and label the player's frame.

  Note on units, for anything tempted to size a captured image by this viewport: don't. It disagrees with the screenshot on both platforms — Android reports the window without the navigation bar (1080x2219 against a 1080x2400 shot) and iOS reports points rather than pixels (390x844 against 1170x2532). Fit by the image's own decoded dimensions.

### Patch Changes

- 9ad41c3: Stop the WDIO service deadlocking a mobile-web Appium session. `beforeCommand` issues its probes — the collector drain and the per-action snapshot's two scripts plus `url`/`title` — from inside the hook wrapping the command it is observing. Desktop chromedriver tolerates that re-entrancy; Appium serialises per session, so each probe enqueued behind the command it was meant to observe and neither resolved. Measured on an emulator: a two-command mobile-web spec passes in 1.6 s without the service and took 6 m 13 s of timeouts with it, every command at the WDIO timeout, with Chrome still on its new-tab page.

  The probes now go straight to the driver's HTTP endpoint for a session whose driver serialises, which is the only escape that does not change the ordering guarantee the pre-action snapshot depends on — the alternative, not awaiting in the hook, trades "state BEFORE this action executes" for every adapter and platform.

  The transport moved to `core` rather than being copied: Nightwatch has needed exactly this since its own command queue posed the same problem, and its `helpers/webdriverHttp.ts` now delegates to it, keeping only the part that is genuinely framework-specific — walking Nightwatch's internal config for the driver's host and port. Two things the Nightwatch version could not do are in the core one because the service needs them: https, and basic auth from the connection's `user`/`key`, since a cloud grid answers 401 without it and a probe that silently 401s reads as a capture gap rather than an error.

  Gated on `isAppiumSession`, not on being native. A native session skips these probes entirely, so the one that needed this is the mobile **web** session — it has a document and is driven through Appium. Desktop keeps `browser.*`, which carries WDIO's own retries and interceptors, because the re-entrancy is only fatal where the driver serialises. A session whose address is not knowable from the connection options also keeps the normal path: guessing localhost would aim a probe at whatever else is listening there.

- 34199c8: Find the collector bundle whether the package resolved to its build or its source. `loadCollectorSource` resolved `@wdio/devtools-script` and then read `script.js` from **that entry's directory**, which only holds when the entry is the built one. The repo tsconfig maps the package to `packages/script/src/index.ts`, and every resolver honouring those paths lands there instead — `tsx` and `ts-node` among them, which is how `wdio run <conf>.ts` loads a config. The read then ENOENTs on `packages/script/src/script.js`.

  Nothing failed loudly, which is why this survived: every caller treats an injection failure as a warning, so the run continued and lost its DOM capture. Surfaced as `Collector re-injection failed: ENOENT … packages/script/src/script.js` on a mobile-web Appium run, and reproduced in three lines against a plain `tsx` entry point, so it was never mobile-specific — any TS-config-driven run was affected.

  The bundle is now looked for beside the entry _and_ at `../dist/script.js`, and a genuine miss reports every path it tried instead of only the last.

- 01a068c: Let every adapter tell a native session from a browser one. Until now only the WDIO service could: the predicate read `browser.isMobile`/`isAndroid`/`isIOS`, which are WDIO runtime flags that Selenium's `WebDriver`, Nightwatch's `browser` and the Python driver do not have. So Selenium and Nightwatch ran their DOM drain, their collector injection and their page-script probes against a native app anyway — the same wasted round trips and `Method is not implemented` errors the service stopped emitting — and the Python adapter read `window.innerWidth` on a session with no window.

  The fact now has one reader, `isNativeAppSession` in shared, which asks the capabilities every adapter already publishes rather than a driver flag. It keys on whether the session named a browser, because a device alone does not answer the question — an Appium session driving Chrome or Safari runs on a phone and has a real page — and it reads both `platformName` and `browserName` one level into vendor options, since a device cloud commonly states them only inside its own bag.

  `SessionCapturerBase` exposes it as `isNativeAppSession`, resolved from the metadata the adapter has already set. That indirection is not decoration: Selenium's own `getCapabilities()` is async, and a guard cannot await it at the point it has to decide. Guards live inside the guarded method rather than at its call sites, which is what the service's own fix established — Selenium's drain has three call sites and Nightwatch's has four.

  Gated per adapter: Selenium's `captureTrace`, `injectScript`, `reinjectIfNavigated` and its performance read (whose 500 ms settle was being spent to reach a document that does not exist); Nightwatch's `captureTrace`, `injectScript`, `anchorAfterNavigation` — which polls the page for its own document identity — and its own performance read; Python's collector, its performance read and its viewport, which now measures the device window rather than asking a page that isn't there for `window.innerWidth`.

  The densest of these is the per-action snapshot, and all three adapters were paying it: two injected scripts plus `url` and `title`, on **every** action. Those four now drop out on a native session while the screenshot — the one probe a native app does serve — is still taken, so the trace keeps its per-action frames. Screenshots and `manage().logs()` are deliberately left alone too: Appium serves both, and logcat arrives through the second, so gating them would lose data rather than save a failed call.

  Two pre-existing bugs fell out of the work, both from the same root: Selenium published its capabilities as selenium-webdriver's `Capabilities` **instance**. That class keeps its data in a private Map and exposes `serialize` only under a Symbol, so the string-keyed `serialize?.()` the adapter called returned `undefined` and the instance reached the dashboard as `{"map_":{}}`. Every Selenium trace therefore carried no `device` and a guessed browser name, and the dashboard's capabilities pane was empty. It is now flattened through the class's own `keys()`/`get()` — which is also what makes the new guards work at all, since they read that bag. The test stub that hid this had a string-keyed `serialize()` no real driver has ever had.

  Reading the device out of vendor options fixes the same field for a cloud session, which previously read as desktop and reached the player framed as a browser window rather than a phone.

  The player's whole mobile layout was also still WDIO-only, in live mode. It gates on `metadata.device`, and only the WDIO service derives one before sending — Selenium, Nightwatch and Python send capabilities alone. So a phone run on those adapters arrived as a desktop session and got the desktop layout, even though the same run's _trace_ was framed correctly, because the exporter derives the device on the way into the zip. The app now derives it from the capabilities when the adapter sent none: one place rather than four — the single ingestion point every live message passes through. A device the adapter did send wins. Live mode only: a trace's device is already derived by the exporter on the way into the zip.

  Not included: a native session still gets no accessibility tree, because deriving one from page source is a capture _feature_ the WDIO service has and the other three do not. Selenium and Nightwatch also still publish no viewport at all, so their traces — desktop ones included — are framed at the reader's 1280x720 fallback. Both are tracked separately.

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

## 1.7.1

### Patch Changes

- c8cf114: Pick up the merged `yazl` 2 to 3 update, the library the trace zip is written with. It is a runtime dependency, so the published range only changes when the package is released.
- 917ff3b: Replay the last field a test fills before it submits, and the page it navigates to. Two ordering faults met here. The post-command collector drain captures the outgoing page's field edits, and it has to reach the driver before the next queued command or those edits die with the document the submit navigates away from; it was issued last, behind the action-snapshot probes and the screenshot, so it took about 130 ms to complete when the navigation left it only 18 ms, and the password fill replayed as an empty box. The drain is now the first request issued when a DOM-mutating command completes, and runs ahead of the performance-log read inside `captureTrace`.

  That alone lost the destination page, because nothing else was really anchoring it: `anchorAfterNavigation` waited for the collector to go MISSING, and under the document-start preload every document instruments itself, so that signal is permanently false. The destination had only ever been anchored by a drain slow enough to land after the navigation. It now waits for the document's own `performance.timeOrigin` to change, which is the same clock a DOM anchor is stamped with, so a replacement is detected whatever the latency and a same-URL re-navigation counts too. The destination anchor is also issued after the row's screenshot and DOM snapshot rather than ahead of them.

- Updated dependencies [7fdbe55]
- Updated dependencies [f158645]
- Updated dependencies [c8cf114]
- Updated dependencies [4993f4a]
  - @wdio/devtools-backend@1.10.0
  - @wdio/devtools-script@1.7.2

## 1.7.0

### Minor Changes

- aeb3804: A trace records the same thing whichever runner produced it, and the player reads it back in that runner's own terms.

  **Locators you can paste into your own test.** The accessibility tree and element overlay used to hand back `a*=Logout` to everyone — WebdriverIO syntax, which Selenium's `By.css` and Nightwatch's `'css selector'` both reject. Each trace now carries its runner, and a captured locator is written in that runner's dialect: WebdriverIO keeps its text form, Selenium gets XPath, and Nightwatch prefers a native CSS locator (`button[type="submit"]`) because it is the one runner that reads a bare selector string under a default strategy. Where an XPath locator is genuinely the best available, the A11y panel names the call that resolves it. The player also resolves XPath now, so those rows draw their overlay boxes, and traces recorded before this still resolve their old locators.

  **Rows name the element they acted on.** Selenium consumes a locator at `findElement` and hands back an opaque handle, so its element rows reached the player with nothing to box or mark — no click points at all. Both Selenium and Nightwatch now carry the element's locator onto the row, including for assertions, which name no element of their own: a `node:assert` resolves its target from the value it was given, and a Nightwatch native assert reads it from the call. A page-level read records that its value belongs to no element, so a title assertion cannot inherit the box of an element that happens to read the same text. WebdriverIO stamps the element a command actually acted on rather than the last one resolved, which was wrong whenever two handles were resolved before either was used.

  **Every document instruments itself.** Selenium now registers its page collector at document start over BiDi, as the WebdriverIO and Nightwatch adapters already did, instead of appending a script after each navigation. On a fast two-page form that recovers input events that were being dropped while the collector came up, and anchors destination pages that previously lived and died unrecorded. Nightwatch re-establishes the same instrumentation when it replaces a session mid-run, which also restores network capture that was silently absent for every session after the first.

  **The action tree matches the run.** Nightwatch's `describe/it` interface showed one group for a whole module; each `it` is now its own group. A Cucumber scenario is named instead of showing a generated id, and nests under its feature. A group no longer repeats its parent's name. `traceGranularity: 'session'` covers a whole Nightwatch run rather than only its last browser session, and `'test'` remains the recommendation for Cucumber.

  **Live mode replays the right page.** The player bounded a row's DOM by the next row in arrival order, which is not the next row in time — a Nightwatch native assert, held back until its outcome is known, could bound a row that ran seconds later. Selenium additionally drained the page only at navigation in live mode, leaving nothing to replay between them. Both are fixed; trace-mode replay is unchanged.

  **Fewer swallowed failures.** A screenshot poll landing inside a click could make the click report success while doing nothing; the recorder now stands aside while an input command is in flight. A driver error is no longer mistaken for a probe result, which could put an error object into a screencast frame and lose the run's entire trace at export. A Nightwatch wait that times out produces a row, so the failure appears in the timeline and the Errors tab rather than only in console text, and Cucumber assertions carry a real pass/fail instead of rendering neutral.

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

### Patch Changes

- Updated dependencies [aeb3804]
- Updated dependencies [acc22dc]
  - @wdio/devtools-backend@1.9.1
  - @wdio/devtools-script@1.7.1

## 1.6.0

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

## 1.5.1

### Patch Changes

- 64d54a9: - Bump @wdio/devtools-core to 1.0.1

## 1.5.0

### Minor Changes

- 66309cf: Add the trace player. `show-trace <trace.zip>` reconstructs a recorded trace and plays it back in the dashboard with a timeline dock, filmstrip, interactive network panel, and keyboard navigation. In trace mode the adapters export a `trace.zip`; the backend reconstructs it and serves it to the player.

### Patch Changes

- Updated dependencies [66309cf]
  - @wdio/devtools-backend@1.8.0

## 1.4.0

### Minor Changes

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

### Patch Changes

- cf011cb: ### ⚡ Improvements
  - Add spec-level trace granularity (`TraceGranularity: 'session' | 'spec'`) to all adapters
    - `spec` mode writes one trace per spec file, keyed on filename
    - Actions within each test are wrapped in `Tracing.tracingGroup` spans for proper nesting in trace viewers
    - Fix `lastSelector` bleed-through between consecutive tests
    - Annotate tracing spans with `it()` test names
- Updated dependencies [93d3851]
  - @wdio/devtools-backend@1.7.0
