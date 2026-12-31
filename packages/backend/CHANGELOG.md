# @wdio/devtools-backend

## 2.5.0

### Minor Changes

- efe185b: Let an AI use the live dashboard with `mcp: true` in the devtools options. In live mode the dashboard then answers MCP: an AI client sees the run so far and each test's actions, errors, console, network, page and source, and can Rerun, Run All, Preserve & Rerun with network replay, Compare and Stop, as the dashboard's buttons do. Add it to the AI client once with `npx -y -p @wdio/devtools-backend devtools-mcp` (`claude mcp add wdio-devtools -- npx -y -p @wdio/devtools-backend devtools-mcp` in Claude Code), which finds the running dashboard on whatever port it took through a record the dashboard keeps under `~/.wdio-devtools/live`; a client configured by URL uses `http://localhost:<port>/mcp`. The run prints both. With several dashboards running, no tool answers from any until you pick one: the AI lists each with its port, framework, project folder, start time and first tests, and `live_select` answers from the one you chose until you ask to switch. The AI never connects as a dashboard, so it neither starts nor ends the run, and a page in the browser cannot call the tools.

### Patch Changes

- bf2e9f8: The run, stop and baseline routes answer only a caller on this machine: a connection from this machine, a `Host` of `localhost`, `127.0.0.1`, `[::1]` or the configured `hostname`, and either no `Origin` or the dashboard's own. Any other web page, a page reached through DNS rebinding, or another machine gets a 403 before anything runs. With `hostname` bound to all interfaces, a dashboard opened from another machine can still watch a run but can no longer start, stop, preserve or compare one.
- 9345d3e: After `live_rerun`, `live_status` reports the test as pending until its new attempt starts, instead of the result the rerun is about to replace, and `live_open` and `live_compare` say that the test is being rerun instead of answering from the old attempt. An AI no longer takes the old failure for the rerun's, or compares the preserved run with itself. A rerun that ends without running the test gives its last result back.
- 917491a: The page's accessibility tree no longer gives an input whose `type` is named like a built-in object property, such as `__proto__`, a role it does not have: it is a textbox, as any other unknown type is. The tree used to show it as `[object Object]`.
- 0144ebf: Pass a rerun's test name to the runner as one literal piece of its argument, wherever the rerun command template puts `{{testName}}`: bare, inside double quotes or inside single quotes, alone or with other text such as `"^{{testName}}$"` or `"Suite {{testName}}"`. A quote, space, `$`, backtick or backslash in a test title can no longer end the argument, add options to the rerun or undo the regex escaping, and a title that starts with `-` is escaped so the runner cannot read it as an option.
- Updated dependencies [69ea226]
- Updated dependencies [917491a]
  - @wdio/devtools-app@1.15.0

## 2.4.1

### Patch Changes

- 28a038b: `start({ port: 0 })` now binds a free port the operating system picks, as `listen(0)` does. It used to treat 0 as no port and ask for 3000, so two backends started with port 0 at the same time could both try 3000 and one would fail with "address already in use". The `devtools-backend` command is unchanged: `--port 0` still falls back to its default.
- 7bc8df8: The Selenium adapter's DevTools backend now exits once its run is over and the dashboard is closed. It runs as a separate process so it outlives the test runner, and nothing stopped it before, so every live run left one behind holding a port, and each new run started on the next port up. A run with `openUi: false`, where no dashboard ever connects, still leaves its backend serving, so its URL can be opened after the run.

  `start()` in `@wdio/devtools-backend` takes an optional `idleExit: { afterMs, onIdle }`: once a dashboard has connected, and then no dashboard and no test process stay connected for `afterMs`, it calls `onIdle`. The Selenium adapter waits 5 seconds, so reloading the dashboard does not end it.

## 2.4.0

### Minor Changes

- 18285f3: Replay network now replays in the recorded order when the preserved run recorded it (`recordOrder: true`). Each `fetch` / XHR answer, timer and animation frame is held, then released one at a time in the order the failed run's page saw it, before the test command that came after it; the page's clock moves only to each released event's recorded time and `Math.random` is seeded, so a failure caused by the order its page saw things in fails on every replay. What the replay cannot follow is skipped and logged. The backend serves the order with the recorded responses, and Compare names the order in its reading after such a replay. The Python adapter still replays the responses without their order.
- d23315c: With `recordOrder` on, a trace zip now carries the recorded page order as `trace.order` (one event per line), and each action placed in that order carries `pageSeq` on its `before` event, so a trace can later be replayed in the order it was recorded. Per-test and per-spec traces carry the events of their own window. The trace reader reads both back. Without `recordOrder`, trace zips are unchanged.
- acda19d: A new `recordOrder` option (default off) records the order in which each page saw its `fetch` and XHR answers, `setTimeout`, `setInterval` and `requestAnimationFrame` callbacks and input events, and keeps it with a preserved test, so a later rerun can replay that order. Each test command's row also says where it fell in that order (one extra page call per command). With the option off, nothing is recorded and no page call is added.
- be95aee: A replay keeps the server out of the run: a `fetch` or `XMLHttpRequest` the recording does not have never reaches it. The page refuses one whose method and path the preserved run never requested before it leaves, as a network error does, and a call beyond the ones the recording made to a URL is failed at the intercept. A request whose URL changes every run, such as a cache-busting or session query, still matches: when its exact URL misses, it takes the next recorded call to the same method and path. The backend serves every recorded request with the responses, and each replayed rerun's log ends with what it blocked. Page loads, scripts, stylesheets and images still reach the server. Driver-side network rows now carry the request's destination, which tells a `fetch` or `XMLHttpRequest` apart from a page's own resources whether or not its body was kept. Each replayed test's report lists what it blocked (`ReplayReport.blocked`), and Compare reads a replay that blocked requests as still following its recording, adding how many it blocked and the first.
- 175a429: Replay network says whether it followed the recording. Every replayed test reports how far it followed its recording (the recorded responses it served and any call that reached the server instead, whether its requests were intercepted at all, the recorded events it released in order and any it could not, the recorded commands it never reached, and, when the run recorded its order, whether the page matched the recorded page at every step), and Compare's reading under Latest run starts with it: "Replay followed the recording: …", or "Replay left the recording: …" with the first place it did not, and then no reading of the baseline. The page checks run on every ordered replay whose recording supports them; there is no separate strict mode or option to choose.
- d1d047b: Preserve & Rerun now reruns a failed test with the network it recorded: each `fetch` / `XMLHttpRequest` call is answered from the preserved run's recording, matched by method, URL and how many times the test had called it (in Firefox page loads too), so the failure can be reproduced as it happened. The Compare tab then reruns the test against that same baseline as often as needed, with Replay network or Rerun live (against the server), and highlights the one the latest run came from, so a replay and a live rerun can be compared with the same failure. Preserve & Rerun on that test then reruns the same way: after Rerun live, it reruns live. When the baseline recorded nothing the browser can be served (in Chrome and Edge page loads always reach the server), Preserve & Rerun reruns live instead and Replay network does not rerun, each with a notice saying why. Messages the dashboard could only log before, such as a failed preserve or a run the framework cannot launch, now show in that notice too.
- 731d3f2: The backend serves a preserved test's recorded responses at `GET /api/baseline/:testUid/responses`, for a rerun that replays them. Each response is an `http(s)` request the driver listed from the test's start with a status and a body, keyed by method, URL and its occurrence in start order; encoding, length, hop-by-hop, proxy, connection-scoped and redacted headers are left out. A run request may name the preserved test in `replayFrom`: the backend then keeps every baseline, passes the uid to the rerun process in `DEVTOOLS_REPLAY_FROM`, and refuses the request with a 409, without announcing a run, when no run was preserved for it.
- b0533e7: With `recordOrder` on, each recorded event and command placement carries a hash of the page's DOM (taken again only once the DOM changed, not for animation frames) and a short list of what the page did since the event before, so a replay can check the page against the recording. An ordered replay's `Date` now reads the recorded page's date from the first released event on, rather than the replay's own.
- 1d92714: The dashboard's reruns of a WebdriverIO test reuse a browser session instead of starting everything again (`warmReruns`, on by default in live mode). The first rerun of a spec file starts a browser and keeps it open; every later rerun of that file runs in a worker that attaches to it, so it starts no launcher, driver or browser, and its pages load from the browser's cache. Before each such rerun the service resets the browser: extra windows closed, cookies deleted, the last origin's storage cleared and the page left on `about:blank`. Reruns the kept session cannot serve start as before: Run all, Cucumber, several capabilities, a runner other than the local one, a spec whose rerun is still running, or `warmReruns: false`. Stop ends the kept session, and closing the dashboard ends them all; the driver is stopped with it when WebdriverIO started it, while a driver the config names (a `port`, a host, a grid) is left running. A rerun that exits before it reaches the kept session, such as one whose edited config fails to load, ends that session, so the spec's next rerun starts a fresh browser. So does a rerun that ends without finishing its cleanup, killed or crashed partway, since its session may still hold what that run set up. The backend takes the handler through `setWarmRerunHandler`.

### Patch Changes

- 868a2de: Preserve & Rerun and per-test trace zips keep the network requests made during each test. Requests whose start time is not epoch time were dropped from both: requests captured in the page (fetch and XHR with their response bodies, and Resource Timing loads), the WebdriverIO service's BiDi requests and Nightwatch's Chrome performance-log requests. A WebdriverIO run kept no network requests at all. Requests are now placed by their epoch time. A preserved attempt also keeps a request that started earlier and was still waiting for its response during the test.
- 4a5c458: One read of the page collector now returns at most 6 MB of trace data, and the adapter reads again until nothing is left. On a heavy page, a test that ran for a few minutes could build a reply of over 20 MB, which Appium's Safari Web Inspector connection cannot carry: an older XCUITest driver exited, and a newer one lost that part of the trace. A single item over 16 MB is kept in a smaller form: a network row without its large bodies, a console entry without its arguments, or a cut error message. A DOM change is always kept whole.
- 7a565e1: The Compare tab reads a preserved test's reruns for you. The backend records how the latest replayed and the latest live rerun against a baseline ended, and Compare shows the reading under Latest run once both have finished, for example "Failed when replayed, passed live: the recorded data caused it." After only one, it names the rerun to try next. Only reruns started from the dashboard count: a run started from a terminal records nothing, and neither does a rerun started while that test is still running, since the stopped attempt's ending could not be told from the rerun's own. Starting or finishing a rerun no longer moves the dashboard's selection to its test; preserving a test still selects it.
- 5d04b62: A request still waiting for its answer when the test ends is now listed, with no status, instead of being left out. A test that timed out on a slow API showed every request but that one, so its trace read as if the page never sent it.

  - WebdriverIO lists each request when the browser sends it and completes the row when the answer arrives, as Selenium and Python already did.
  - Nightwatch, reading Chrome's performance log, keeps a request that started in one read of the log until a later read shows it finish. A request that started and finished in different reads was dropped before; one still open at a read is now listed with no status. Each hop of a redirect now gets a row of its own, with its 3xx status, as it already did with BiDi.
  - A trace now marks such a request as still in flight, so the player shows it that way rather than as a failed request with status 0, and `@wdio/opentelemetry` no longer counts it as failed. A request the browser gave up on still reads as failed, and traces written before this release read as they did.

- 9cac084: Compare no longer reads "the test or app is broken" when a replay and a live rerun both fail but the live rerun failed on other data. A data flake can fail live too, on a different value: Compare now says the two failures received different values (for example, live received "erik" where the baseline received "1223"), without claiming a cause: when the server sends different data each run, more live reruns tell a data flake from a broken test or app. The backend keeps a failed rerun's error message with its outcome so Compare can tell the two apart.
- e666c61: In a replayed rerun, each network row whose response the adapter served from the preserved run's recording carries `replayed: true`; a request it let through to the server does not. The Compare tab's network section marks those requests `replayed`, with a title saying the request was answered from the baseline's recording, and the Network tab's request details list them as served from the baseline's recording. Nightwatch marks them only with its `bidi: true` option, since without it its network rows do not come from WebDriver BiDi. A saved trace keeps the mark. A request that differs only because it reached the server, such as a page load in Chrome or Edge, is then told apart from one the recording answered.
- 86ed7a0: With BiDi serving the session, a fetch or XHR the page makes is listed once and keeps its bodies. Its BiDi row now also carries the request and response bodies the page's own patch read. The WebdriverIO service and Nightwatch listed each fetch twice (a BiDi row without bodies beside the page's row), and Selenium kept only the BiDi row, so its fetch rows had no bodies in the Network tab or the trace. The page's XHR rows are now stamped when the request is sent rather than opened, which is when the browser starts it. A fetch called with a `Request` object is recorded with that request's method and headers, as fetch() sends it. A redirected fetch gives its request body to the row it was sent as and its response body to the row of the page it landed on, rather than listing the landed page's body on the 3xx row.
- 4a9c4e8: Replay network now replays in the recorded order on Selenium and Nightwatch too, when the preserved run recorded it (`recordOrder: true`). Before each test command, the `fetch` / XHR answers, timers, animation frames and clicks the failed run's page saw before that command are released one at a time in that order, so a failure caused by the order its page saw things in fails on every replay. Selenium releases them just before the command's first request to the driver, Nightwatch in its command queue just before the command runs; a wait also releases what the page saw while it waited. New `pnpm demo:selenium:race` and `pnpm demo:nightwatch:race` examples run the race test on each. With `recordOrder`, a command's row now starts once its place in the page's order is taken, and a retried or polled row keeps its first attempt's place along with its start, so Compare places each answer on the same side of a step in the recorded run and in its replay. A Selenium command that waits on the page (a `driver.wait` poll, or a lookup under an implicit wait) also records where the page was when it returned, and its replay releases what the page saw while it ran only up to there.
- bc7404c: Preserving a test after it was rerun keeps only its latest attempt. The backend dropped a test's earlier attempt by the uid its commands were tagged with, but an adapter does not always tag them with the test row's uid (the WebdriverIO service computes its own, and Nightwatch's per-file hooks reuse the first test's), so every earlier attempt stayed and Compare showed the commands of each run in a row. An earlier attempt's commands are now also dropped when they ran inside that attempt and their call site is in the test's own lines, which leaves a parallel test's commands in place.
- a9ecb26: A replay no longer reads "Replay left the recording: N calls to recorded URLs reached the server" for a page's own fonts, recorded responses that have no content, or a call the recorded run never got an answer to.

  - Chrome reports a font a stylesheet loads with an empty request destination, as it does for a `fetch` or XHR, so fonts were recorded as calls and held. Such a request is now recorded as a font, and left to the server with the page's other files.
  - A `fetch` or XHR's recorded response with no content (status 204, 205 or 304, or `content-length: 0`) is served from the recording with an empty body, where it went to the server because no body was kept.
  - A call the recorded run never got an answer to (no response headers), such as a long poll still open when the test ended, now stays open during a replay, as it did then, and is counted neither as served nor as reaching the server. It is failed when the run ends, so none is still open in a session kept for the next rerun.
  - A `fetch` or XHR row takes its status when its response starts, as Selenium's already did, so a stream still open when a test ends shows its status and a replay does not take it for a call that was never answered.

- 4aca90d: The trace player shows the response body of a fetch or XHR call captured in the page. The trace zip stored the body, but it wrote the row's mime type as empty, so the player treated the body as binary and left it out. The zip now takes the mime type from the response's `content-type` header, and the player reads it from there for zips written before this fix.
- ced0b70: A trace zip keeps why the browser gave up on a request. A request answered and then cancelled, such as a 404 script Chrome stops loading or a response cancelled mid-download, keeps the status it was answered with, so its error is what marks it failed. The zip now stores that error beside the status, and the trace player shows it. `wdio-otel` reports such a request as `http.request.failed`, whatever its status, with the error in `error.message`.
- Updated dependencies [8c76c99]
- Updated dependencies [4a5c458]
- Updated dependencies [d3e85c4]
- Updated dependencies [24d1627]
- Updated dependencies [47f2d46]
- Updated dependencies [7a565e1]
- Updated dependencies [5d04b62]
- Updated dependencies [9cac084]
- Updated dependencies [26a3985]
- Updated dependencies [e666c61]
- Updated dependencies [a7b7cb3]
- Updated dependencies [18285f3]
- Updated dependencies [7022ae0]
- Updated dependencies [d23315c]
- Updated dependencies [be95aee]
- Updated dependencies [175a429]
- Updated dependencies [d1d047b]
- Updated dependencies [d877fc2]
- Updated dependencies [f5eb5a0]
- Updated dependencies [b0533e7]
- Updated dependencies [4aca90d]
- Updated dependencies [ced0b70]
  - @wdio/devtools-app@1.14.0
  - @wdio/devtools-script@1.10.0

## 2.3.0

### Minor Changes

- 257e7fb: A trace the backend writes for the Python adapter now carries the element list and accessibility tree of each native app action. The adapter sends the page source it read for the action, and the backend parses it with the same code the JavaScript adapters run, so the A11y tab and the element locators read the same in all four adapters. The backend now depends on `@xmldom/xmldom` and `xpath` to do so.

### Patch Changes

- 8f55484: Native per-action snapshots generate element locators once instead of twice: the element list reuses the locators already built for the visible elements. In a local benchmark on an 846 KB page source, a capture's locator work dropped from 3.2 s to 0.8 s. A name containing `&`, `<` or `"` is now recognised as unique again, so such an element keeps its accessibility-id locator instead of falling back to XPath. The element tree `@wdio/elements` returns now carries those locators, so a snapshot serialized from it reuses them, and two same-type elements with identical bounds no longer share one `.instance()` index. `minAttributeCount` no longer counts the internal `_`-prefixed attributes the tree carries.
- 2312829: The npm description and keywords of each adapter and the backend now say what it is for: debugging tests in that framework, with a live dashboard and replayable trace files. The repository link of the service, backend, app and script packages now points at the folder each one lives in, so npm's link to the source no longer leads to a missing page.
- c83d10f: Typed passwords and credentials are now redacted by default. Before a test types into an `<input type="password">` (WebdriverIO `setValue` / `addValue`, Selenium `sendKeys`, Nightwatch `setValue` / `setPassword` / `sendKeys` / `updateValue`), the adapter reads the field's type, one driver round trip capped at 2 s, and for a password field replaces the typed value with `••••`, a fixed placeholder that hides its length, in the row that types it and in everything sent or written after it: command rows, results and errors, `transcript.md`, console lines and captured stdout, network URLs, headers and bodies, the DOM and its mutations, the element and accessibility captures, the test source and the suite tree. The values of `Authorization`, `Proxy-Authorization`, `Cookie` and `Set-Cookie` in every network row and the trace's HAR are replaced too, keeping the header names, as are the cookie values a navigation row records and the `value` of every cookie a command returns. All of it follows `maskInputs`: `maskInputs: false` turns it off with the page masking.

  New `secrets` option for any other value, redacted from the start of the run:

  ```ts
  secrets: ["SuperSecretPassword!", { env: "LOGIN_PASSWORD" }];
  ```

  A string is the value; `{ env: 'NAME' }` reads it from that environment variable when the adapter starts. A value shorter than 4 characters, or an unset variable, is skipped, and one warning gives the count of skipped entries, never a value or a variable name. A value inside a longer string is replaced, as are its JSON-escaped, URL-encoded and form-encoded forms and a typing row with special keys such as Shift pressed between its parts; a per-spec or per-test archive written before a later test typed a password is rewritten without it at the end of the run; a prefix of a value is not, since the page already masks a password field's own keystrokes. A secret on a JavaScript runner's command line reaches the dashboard's Run-all and Rerun commands as `••••`; pass it through an environment variable. Not redacted: screenshots and the screencast (pixels), base64 data such as an image, keys sent with no target element, a value typed into a field that is not a password field unless it is listed, and frames a live dashboard received before the password was typed (the test source, the login page's text), an Allure attachment made before a later test typed it, a password written in pieces across string literals in the test source; see the README's "Secret redaction" section.

- 3974efe: A console line or network request sent while the adapter is still reading whether a typed field is a password is now held until that read settles (at most 2 s) and then sent with the password redacted. Before, a frame the typing itself set off could reach the live dashboard before the password was learned. A per-test archive rewritten at the end of the run now also redacts a stored body that is only a number, such as a numeric password.
- 68a8b2e: The published type declarations are now self-contained. They imported types from internal packages that are not published (the service through `../packages/...` paths outside the installed package, the others from `@wdio/devtools-shared`), so a consumer got `TS2307` with `skipLibCheck` off, and with it on the options inherited from the shared base were missing: a typed `ServiceOptions` rejected `mode`, `traceGranularity` and the other DevTools options as unknown properties. Those types are now declared in each package. The service ships one declaration file per entry (`index`, `types`, `launcher`) instead of one per source file.
- 488f142: Pick up `ws` 8.23.0, a security fix: a peer that floods pings can no longer make the WebSocket server or client buffer pongs without bound.
- Updated dependencies [d2dc04c]
- Updated dependencies [2312829]
  - @wdio/devtools-app@1.13.1
  - @wdio/devtools-script@1.9.1

## 2.2.0

### Minor Changes

- d0f8f2a: The trace player can open a trace from a URL and link into it. The hosted player reads `?trace=<url>` (a signed URL can be pasted as it is when `trace` is the last parameter, or percent-encoded anywhere), downloads the zip (https only, or the player's own origin; the host must send `Access-Control-Allow-Origin`; no credentials are sent; up to 512 MB; given up after 30 seconds without data) and opens it in the tab, reporting a refused URL, a failed or blocked request, an error status, a stalled or oversize download or a file that is not a zip. Its Content-Security-Policy admits `connect-src https:` for that download; every other directive is unchanged, and `show-trace` keeps its policy. In the hosted player and `show-trace` alike, the address hash `#action=<callId>&tab=<tab>` opens the trace on that action (its `callId` in the zip) with that bottom tab open, and the player keeps the hash up to date as you pick actions and tabs, so the address bar links to what you see. The link applies to the trace the page opened with; opening another trace by hand clears it, and a run of several traces links the tab only. Opening a trace no longer switches the bottom dock to the Log tab on its own; it opens on the tab last used.
- 0ae4f43: The trace player opens several traces at once. `show-trace` accepts several zips or a folder (`npx show-trace test-results/`), and the hosted player takes several zips through its Open button, or zips and folders dropped on the page. The player then lists every trace beside the timeline, one row per test with its outcome, failures first and then in run order, and plays the one picked without reloading. With `traceGranularity: 'test'` a run is a folder of per-test zips, so the whole run opens in one go. A zip records no test state, so the outcome is read from the trace: failed when an action or step failed, passed when it holds actions and none failed, unknown when it holds none. Files in the folder that are not zips are skipped, and a zip that cannot be opened is listed with the reason without stopping the rest. Opening a single zip works exactly as before.
- 671aa04: Trace mode now stores the stylesheets and fonts the page used, and the player replays them from the archive instead of the site under test, so a replayed page renders the same after the site changes, for a site the viewer cannot reach, and in the hosted player for an `http` site. The new `traceResources` option is `'styles'` by default and `'none'` to store nothing; images still load from the site. Each resource is read back by the page collector from the browser's HTTP cache (cross-origin only where the site allows CORS), stored once per archive by content hash and only when that archive's pages reference it, and capped at 1 MiB per resource and 8 MiB per archive. Those reads do not appear as network rows. Live mode is unchanged and reads nothing back.

### Patch Changes

- e50c3b0: A trace zip stores each action screenshot once. The `frame-snapshot` event for an action used to carry its screenshot again as base64 inside the page it describes, beside the same screenshot under `resources/`; it now references that file through `resourceOverrides`, which a trace viewer resolves to the stored image. On a WebdriverIO cucumber example trace this takes the zip from 1.63 MB to 1.10 MB and `trace.trace` from 538 KB to 5 KB. The DevTools trace player reads such a zip as before.
- 5ef8f48: Password fields are now masked in the replayed page by default, in live and trace mode alike. The collector replaces the value of every `<input type="password">` with `••••`, a fixed placeholder that hides its length, before it leaves the browser: the DOM anchor, the per-keystroke field-state records and `value` attribute mutations all carry the placeholder, and a field a show-password toggle turned into a text input stays masked. Other fields are recorded as typed, and command rows (the Actions list, the trace's action titles, `transcript.md`) keep the real typed text, password included.

  Two options control it: `maskSelectors: ['.account-number']` also masks the text, value and text-bearing attributes (`aria-label`, `title`, `alt`, `placeholder`) of every element a CSS selector matches in the replayed page (the A11y tab and the element list then name it `••••` and never locate it by its text), and `maskInputs: false` turns the password masking off. Masking only changes the replayed page: the typed password is still in its command row, and screenshots, console lines and request bodies are not masked; see the README's "Password masking" section.

- 7781c2a: A replayed trace runs no script. The page a trace recorded is rendered in a sandboxed frame, scripts, inline event handlers, `srcdoc` and `javascript:` URLs are dropped from it on every update, not only the first render, and the dashboard and `show-trace` now send the same Content-Security-Policy as the hosted player. A trace someone else recorded can therefore be opened safely in any of them.
- 771f3a9: Reject non-2xx WebDriver HTTP probe replies before they are treated as screenshot payloads, and ignore non-string screenshots across action snapshot capture, screencast polling, and trace export so a late screenshot after session teardown never aborts writing the trace zip.
- 730a86d: A trace's screenshots are named by their actual image format. A PNG capture used to be stored as `resources/<page>-<timestamp>.jpeg`, so a viewer that takes the content type from the file name served it as `image/jpeg`; it is now `.png`, and so is a PNG frame of the dense filmstrip. Traces written before this change still open.
- 7aa154b: The accessibility-tree and interactable-element scripts now share one copy of the accessible-name steps they had in common. Names, locators and every export are unchanged.
- 5b5d921: Open large traces faster and in less memory: the player now reads a trace zip's directory and streams up front, and each frame image, stored response body, stylesheet and font only when it shows it, instead of unpacking and base64-encoding every entry before the first render. The filmstrip draws as many frames as fit its width. `show-trace` serves a single zip the way it serves several, for the player to read with the same reader; `start({ trace })` still serves a reconstructed payload whose frames carry their images inline as base64 (`LegacyTracePlayerData`, the shape older backends serve), and the player plays one served that way. A player trace is never written to browser storage.
- 9b17206: The backend's `@wdio/logger` dependency was pinned to exactly 10.0.0 and is now `^10.0.0`, so it shares the `@wdio/logger` the rest of a WebdriverIO 10 install already has instead of adding a second copy.
- Updated dependencies [19da812]
- Updated dependencies [938e36a]
- Updated dependencies [d0f8f2a]
- Updated dependencies [0fd97cf]
- Updated dependencies [5ef8f48]
- Updated dependencies [0ae4f43]
- Updated dependencies [dfb49fd]
- Updated dependencies [7781c2a]
- Updated dependencies [8211eee]
- Updated dependencies [671aa04]
- Updated dependencies [5b5d921]
  - @wdio/devtools-app@1.13.0
  - @wdio/devtools-script@1.9.0

## 2.1.0

### Minor Changes

- b6bed61: A command row can now name the row whose execution issued it (`parentId`), and the dashboard and the trace player nest such rows under that row, collapsed by default and open when it failed or holds the selected row. Selecting a nested row replays its page exactly as a top-level row does. This is how a wait shows the commands its condition issued. A command that failed under a wait that then passed is a poll the wait retried past: it renders neutral, with its error as the row's tooltip, stays out of the Errors tab and is not written as a failed action in the trace. Under a wait that timed out, its commands keep their errors. A trace recorded without nested rows reads back unchanged.
- 97e099f: Require Node.js 22.23.4, 24.22.1, 26.12.1 or a later release of these lines. These are the first releases with the updated CA store for the eMudhra intermediate CA compromise ("ca-cert (eMudhra Intermediate CA Compromise) on 26.x, 24.x, 22.x" in the [October 2026 security releases](https://nodejs.org/en/blog/vulnerability/october-2026-security-releases)). Older versions trust intermediates whose private keys are public. `engines` only warns, except with Yarn 1 or `npm --engine-strict`.

### Patch Changes

- 0b4c91e: A test file sitting directly inside a `node_modules` folder no longer gets its video and trace written next to it; output falls back to the config or working directory, as it already did for a test file deeper inside `node_modules`. Capabilities given as an array are no longer read as a native mobile session.
- 4b2f233: Enable Run all for Nightwatch, which the dashboard disabled although the backend could already run the whole config. Run all now replays the selection the run was launched with (spec paths, `--tag`, `--group`, `--env` and the like) rather than every spec in the config, and a rerun in between does not narrow it.
- 0b6216a: The backend serves the page scripts that probe, inject and drain the DOM collector and read navigation timings at `/api/page-scripts`, so the Python adapter runs the same scripts as the JS adapters instead of its own copies. The Selenium and Nightwatch adapters now inject the collector with that same shared script.
- Updated dependencies [0b4c91e]
- Updated dependencies [b6bed61]
- Updated dependencies [4b2f233]
  - @wdio/devtools-app@1.12.0

## 2.0.0

### Major Changes

- 929f99b: The package requires Node 22.19 or newer and says so in `engines`. Its `@wdio/logger` dependency moves to the 10.x line, which needs that Node; Node 18 and 20 are past end of life and were not tested. A WebdriverIO 9 project on Node 22 is unaffected.

### Patch Changes

- 146e214: Capture network requests on browsers without WebDriver BiDi: Safari, and every session Appium serves. Network capture rode on BiDi (or, in Nightwatch, Chrome's performance log), so those sessions showed an empty Network tab. The injected page collector now also reads the document's Resource Timing buffer, which every browser keeps: the document, scripts, styles, images and fonts, each with its timing phases and size, and on Chromium its status. It reads the buffer at install, so loads made before the collector existed are included, then observes. The collector's existing `fetch`/`XMLHttpRequest` patch keeps supplying headers, status and bodies for the calls the page makes, and a request both saw is listed once.

  What Resource Timing cannot see is stated rather than left blank: the detail card of such a request names that this browser exposes no headers or body for it (and on Safari no status), a request with no status is coloured as unknown rather than as still in flight, the method column is a dash where the browser names none, and the trace's `trace.network` entry carries `_source: "resource-timing"` and the captured `_resourceType` so a reopened trace renders the same row rather than a failed request. When BiDi is serving a session, the Resource Timing rows are dropped at ingest, so Chrome sessions are unchanged. Serving means delivering, not subscribed: against Appium 3.7's XCUITest driver the BiDi inspectors attach and then send no event, so each adapter now counts BiDi as a source only once a network event has arrived (the Selenium adapter applies the same rule to its console gate). Nightwatch's performance log, which is read after the page is drained, now upgrades the page's row for each load in place with the headers and status it has, so a Chrome session lists each request once and a Safari or Appium session whose capabilities still name a performance log is not left with an empty tab. A native app session has no document and still has no network capture, because the driver exposes none. A mobile Chrome session, which opens on the browser's own new-tab page before the first navigation, no longer lists that page, and a second injection of the collector into a document keeps the first one instead of replacing it and dropping what it had buffered. A `driver.wait()` in a Selenium test now shows as the one command the test made rather than a row per poll. Safari delivers synthesized clicks only to its frontmost window and reports success either way, so once the live dashboard took the front every click reached nothing. The Selenium adapter now brings the session's own window forward before each element click, key input, clear or submit on Safari, and opens its dashboard behind it; the WDIO service, Nightwatch and Python bring Safari forward once after the session starts. The collector injected into a loaded page no longer waits for an animation frame before it starts listening, which on Safari under automation could be never, so a live run on Safari no longer replays an unchanging page with empty fields. On a browser without document-start injection (Safari, Appium), the Selenium adapter's navigation now resolves only once the collector is in the destination, so typing that follows a navigation is captured instead of racing the injection, and the collector's DOM anchor carries each form control's current value and checked state, so a form typed into before the collector arrived no longer replays empty.

- 86fb9c5: A rerun whose process exited before it reported anything, such as a config preflight refusing to start or a missing driver, left the dashboard showing "Running" with only a Stop button, so it could not be rerun. The backend now tells the dashboard when that happens. The tests the run never reached are marked failed with the exit code or signal as their error, and a suite or Run All rerun, which has no test left to mark, shows the reason on its suite and in the Errors tab.
- Updated dependencies [1470764]
- Updated dependencies [146e214]
- Updated dependencies [86fb9c5]
- Updated dependencies [7efa2a4]
  - @wdio/devtools-app@1.11.3
  - @wdio/devtools-script@1.8.0

## 1.11.2

### Patch Changes

- a4847ee: Build the dashboard with preact 11, which renders the DOM replay. Raise the `ws` floor to 8.22.0 for every adapter and the backend, and the service's `@babel/traverse` and `@babel/types` floors to 7.29.8. Babel stays on 7: Babel 8 requires Node 22.18 or newer, and the service runs inside WebdriverIO 9 projects that support Node 18.20 and up.
- f49e9f4: Raise the minimum versions of the dashboard server's dependencies: `fastify` to 5.12.5, `@fastify/static` to 10.1.5 and `@fastify/websocket` to 11.3.1. A fresh install already resolves these, but an existing lockfile could keep the older releases the previous ranges allowed.
- Updated dependencies [a4847ee]
- Updated dependencies [dc2ae05]
- Updated dependencies [954faec]
  - @wdio/devtools-app@1.11.2
  - @wdio/devtools-script@1.7.5

## 1.11.1

### Patch Changes

- bde7358: Pass the run-everything command to a rerun child. A child is spawned with one test named on its command line, so an adapter that derives its Run-all command from its own invocation republishes "run that one test" as the command for running everything — after which Run-all reruns only whatever was last reran. The child cannot reconstruct what it was narrowed from, so the spawner now hands the original down alongside the rest of the reuse handshake.
- Updated dependencies [3a36ff0]
- Updated dependencies [f2305b4]
  - @wdio/devtools-app@1.11.1
  - @wdio/devtools-script@1.7.4

## 1.11.0

### Minor Changes

- 1e4a434: Serve the page-side collector at `/api/collector`. Adapters used to locate the collector bundle on disk by walking up for `packages/script/dist/script.js`, which exists only in a monorepo checkout — an adapter installed from a package registry found nothing, and DOM replay silently disappeared while commands, console, network and screencast all kept working.

  The backend now depends on `@wdio/devtools-script` and serves its source, resolved once at startup the same way the app bundle already is. That makes the collector version-matched to the backend by construction rather than pinned separately in every language, and a new adapter needs an HTTP GET instead of its own copy of a 200KB file. Resolution failure throws at startup rather than degrading, matching `getDevtoolsApp`: a backend that cannot hand out the collector is broken, and a silent failure here resurfaces as a mysteriously empty preview panel in whichever adapter connected.

- f8f6ffd: Carry a native mobile session's viewport, capabilities and device into the trace. A native Appium session produced a zip claiming `viewport: 1280x720` and `browserName: chromium` — both the exporter's own fallbacks rather than anything measured. Three separate causes had to be fixed together, because none of them is useful alone.

  The values were never read: the WDIO service skipped its metadata send entirely for a native session, because it resolves the viewport from `window.visualViewport` and a native app has no DOM. It now reads the window off the driver instead (`getWindowSize`, measured at 1080x2219 on a Pixel 7 — the window minus the navigation bar), and degrades to no viewport rather than failing the session if that read is refused.

  Reading them would not have been enough: the capturer's `metadata` — the copy the exporter serializes — was only ever written by the page-side collector's payload, while `sendUpstream` merely transmits. A value resolved on the driver therefore reached a live dashboard and was dropped before the zip. `SessionCapturer.mergeMetadata` now stores as well as publishes, and merges rather than replaces so a later push naming only a url cannot wipe the device.

  And there was nowhere in the zip to put the device: `browserName` is normalized to `chromium` for android/iOS, `platform` names the HOST OS, and the reader rebuilt capabilities as `{ browserName }` alone, so the device survived only as prose inside `title` and every consumer re-derived "was this a phone?" from a heuristic. A `DeviceInfo` type and a single `deviceFromCapabilities` reader now live in shared, the zip states it as a `device` extension field on `context-options` (the same pattern the existing `runner` field uses), and the trace reader narrows it back in and puts the platform back onto the rebuilt capabilities. The naming order is what real hardware requires: `appium:deviceName` then `deviceModel` then `deviceName`, rejecting any candidate that merely repeats the udid — a device cloud reports an Android serial as both `deviceName` and `udid` and the friendly name only in `deviceModel`, while iOS reports a friendly `deviceName` with `udid` separate.

  Because the field is derived in the exporter from capabilities every adapter already sends, Selenium, Nightwatch and the Python adapter gain it with no adapter-side change. The viewport read is per-adapter and remains done only in the WDIO service; Selenium and Nightwatch set no viewport at all today, desktop or native, so their zips still take the exporter's fallback.

  The Metadata tab shows it as a `Device` row (`iPhone 17 (ios 18.1)`), which is all that reads it for now; #347 is the consumer this unblocks, and is what will shape and label the player's frame.

  Note on units, for anything tempted to size a captured image by this viewport: don't. It disagrees with the screenshot on both platforms — Android reports the window without the navigation bar (1080x2219 against a 1080x2400 shot) and iOS reports points rather than pixels (390x844 against 1170x2532). Fit by the image's own decoded dimensions.

### Patch Changes

- afc07ca: Take one DOM capture per action again. Trace mode had grown a second, eager post-action capture beside the pre-action one, with a `readyState` poll and a 250 ms pause on top to hide the fact that the eager one lands while the screen is still moving — so every action paid two captures, and on a native Appium session each capture is two serial round trips. Measured on the native example spec: 15 screenshots and 15 page-source reads against 8 and 8, and a 14.0–14.7 s test against 11.4 s, with the captured frames equivalent.

  The pre-action capture is the one that was right: taken before the command is issued, it is the moment the driver is guaranteed idle, so an action's result is the next action's "before". Only the last action has no successor to hand its result to, so a settle survives in exactly that one place, and it is gated rather than timed — no navigation, no wait. The eager capture, the poll that patched it and the document tag it was built on are deleted. Two related fixes ride along: a row with no capture of its own now replays the latest state at or before it rather than the nearest in absolute distance, which could hand it its successor's; and the screencast poll keeps at most one screenshot outstanding, so it cannot queue ahead of the test's own commands on a serialised driver.

- Updated dependencies [79f9263]
- Updated dependencies [a56c36e]
- Updated dependencies [ae1fd6a]
- Updated dependencies [70f73a8]
- Updated dependencies [f8f6ffd]
- Updated dependencies [01a068c]
- Updated dependencies [993cb61]
- Updated dependencies [70d5260]
  - @wdio/devtools-app@1.11.0
  - @wdio/devtools-script@1.7.3

## 1.10.0

### Minor Changes

- 7fdbe55: The backend ships a runnable entry, so a non-Node adapter can start the dashboard itself.

  - `dist/server.js` is a new CLI entry, exposed as the `devtools-backend` bin. `node packages/backend/dist/server.js` and `npx @wdio/devtools-backend` both start the live dashboard, and `--port` / `--hostname` / `--help` are accepted.
  - `dist/index.js` stays the library entry the JS adapters import in-process. Its "start if run directly" guard is gone rather than repaired: `show-trace.ts` imports `start` from index, which makes index a shared module whose body tsup hoists into `dist/chunk-*.js`, and there `import.meta.url` is the chunk's path and can never equal `process.argv[1]`. The guard was therefore dead in every build, which is why `node dist/index.js` imported a module and exited 0 without serving. A leaf entry keeps its body in its own output file, so the new file needs no guard at all.
  - `dev:app` now runs `dist/server.js`, since it was watching an entry that could not start.

### Patch Changes

- f158645: The published tarball ships `dist` and the README only. Without a `files` field, and with no `.npmignore` in the package, npm was including every `.ts` in `src/` and the whole of `tests/`. That matters now that `npx @wdio/devtools-backend` is a supported entry point rather than an internal dependency.
- c8cf114: Pick up the merged dependency updates for the server's own stack: `@fastify/rate-limit` 10 to 11 and `@fastify/static` 9 to 10, plus `@wdio/cli` 9.28.0 to 9.30.1 and `@wdio/logger` 9.18.0 to 9.29.1. All four are runtime dependencies, so the published ranges only change when the package is released — which matters more than usual now that `npx @wdio/devtools-backend` is a supported entry point and resolves them itself.
- Updated dependencies [c8cf114]
  - @wdio/devtools-app@1.10.1

## 1.9.1

### Patch Changes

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

- Updated dependencies [87a2bad]
- Updated dependencies [aeb3804]
- Updated dependencies [acc22dc]
  - @wdio/devtools-app@1.10.0

## 1.9.0

### Minor Changes

- b28de26: Trace mode: a portable `trace.zip` artifact and first-party `show-trace` player, at parity across WebdriverIO, Selenium, and Nightwatch.

  - **Trace mode** (`mode: 'trace'`) writes a portable artifact under `test-results/` with no dashboard window — `traceFormat` (`zip` | `ndjson-directory`), `traceGranularity` (`session` | `spec` | `test`), and retry-aware `tracePolicy` retention.
  - **Trace player** (`show-trace`): DOM time-travel replayed from the mutation stream, an A11y tab and pick-locator element overlay, a Transcript tab with Copy-for-LLM, Errors/Console/Network/Source panels, and a scrubbable filmstrip timeline.
  - **Per-test artifacts**: `screenshot` and `video` at `traceGranularity: 'test'`, a dense `filmstrip` into the trace, an `emitArtifactsManifest` index for CI, and inline Allure attachment (WebdriverIO + Selenium).
  - **Assertion capture** (`captureAssertions`, on by default): `node:assert` and framework matchers render as trace action rows.

  The trace format and player are identical across all three adapters; capture completeness varies per adapter (see the cross-framework support docs).

### Patch Changes

- Updated dependencies [b28de26]
  - @wdio/devtools-app@1.9.0

## 1.8.0

### Minor Changes

- 66309cf: Add the trace player. `show-trace <trace.zip>` reconstructs a recorded trace and plays it back in the dashboard with a timeline dock, filmstrip, interactive network panel, and keyboard navigation. In trace mode the adapters export a `trace.zip`; the backend reconstructs it and serves it to the player.

### Patch Changes

- Updated dependencies [66309cf]
  - @wdio/devtools-app@1.8.0

## 1.7.0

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

- Updated dependencies [93d3851]
  - @wdio/devtools-app@1.7.0
