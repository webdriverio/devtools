---
paths:
  - "packages/core/src/{bidi,bidi-attach,appium-interceptor,request-type,net,network-row-id,network-twins,page-bodies,selenium-bidi}.ts"
  - "packages/shared/src/{network-twins,page-bodies}.ts"
  - "packages/selenium-devtools-py/src/selenium_devtools/{network_twins,page_bodies}.py"
  - "packages/service/src/{bidi-listeners,page-bodies}.ts"
  - "packages/script/src/{collector,index}.ts"
  - "packages/script/src/collectors/**"
  - "packages/trace/src/{trace-network,trace-har}.ts"
  - "packages/nightwatch-devtools/src/{session,session-init}.ts"
  - "packages/nightwatch-devtools/src/helpers/perfLogs.ts"
  - "packages/shared/src/types.ts"
  - "packages/shared/src/browser-schemes.ts"
  - "packages/selenium-devtools-py/src/selenium_devtools/{bidi,frames}.py"
---

# Network capture

Three sources: driver-side (BiDi, Nightwatch's Chrome performance log), the collector's patched fetch/XHR (the only source with bodies), and the page's Resource Timing buffer (the floor).

## Rules

- Do not gate Resource Timing collection (`script/src/collectors/resourceTiming.ts`) on browser or capability. Why: it is the only network source without BiDi (Safari, every Appium session).
- Do not record a failed patched fetch/XHR as a failed row. Why: tried and reverted; beside BiDi's row each blocked beacon was listed twice (Nightwatch example, 35 to 67 failure rows). Keep the call's held Resource Timing entry instead (`NetworkRequestCollector.#releaseClaim` returns it to the list); it is the request's only record.
- Hold a Resource Timing entry that arrives before its patched call answers until the call records it or drops it (`collectors/networkRequests.ts` `consumeClaim`). Why: the request keeps one record.
- Do not treat a requested performance-log capability as proof the log is served. Why: a capability can name a log the driver never serves (XCUITest). Overlay each log entry onto the page's row for that load (`perfLogs.ts` `upgradeResourceTimingRows`), keeping the row's id, clock and phases. Why for the overlay: the log's monotonic clock only diffs within a session, so log rows are dated from CDP `wallTime`.
- Pair a log-listed load through `loadsListedByLog`, spent per load by `withoutLoadsTheLogListed`, and clear it at the next driver drain and in `armReplacedSession`. Why: a scan of the session's rows dropped a second request to the same URL (a 204 after a JSON response lost its only row); a load kept longer takes the row of the next request to that URL.
- Keep the first collector: a second bundle evaluation reuses `window.wdioTraceCollector` (`script/src/collector.ts`) and skips the setup gated on `alreadyInstalled` (`script/src/index.ts`: body wait, initial DOM capture, observer). Why: a replacement dropped buffered loads; Nightwatch injecting twice on Android Chrome via Appium gave 0 network rows.
- Make each `core/bidi.ts` request and response handler ignore the other's events by shape (`response` present or absent; the fetch-error handler by `errorText`). Why: `NetworkInspector` hands every event to every subscriber; unguarded, every request in a Selenium Chrome trace was listed twice.
- Give each redirect hop a row of its own, its id from `networkRowId` (`core/network-row-id.ts`; Python `frames.network_row_id`, held equal by `mirror-vectors.json`): the request id for the first hop, the id with BiDi's `redirectCount` after it, each on its own clock. Key tracked rows by that id (`MAX_TRACKED_REQUESTS`), match every answer and failure to its hop by its own `redirectCount`, and replace a row only when the same hop is sent again. Why: one row per chain showed a form submit as the `GET` it landed on, losing the `POST` and its 3xx; and matching by the latest hop left the `POST` pending when the next hop was sent before it was answered. The WebdriverIO service has handlers of its own and lists one row per response.
- Report a hop's request headers as the browser gives them; nothing copies headers across hops. Why: a hop after a 303 can carry the `POST`'s `content-type` and `origin` in Chrome's BiDi event, which is the browser's report, not ours.
- Close a failed BiDi fetch as status 0 with the browser's `errorText`, through the inspector's `fetchError` hook (`subscribeFetchErrors`). Why: otherwise every blocked beacon stays pending for the session.
- Write Resource Timing rows with `NETWORK_CAPTURE_SOURCE.RESOURCE_TIMING` (`shared/src/types.ts`), method `''` unless the load is parser-initiated (`GET`), and let the HAR writer add `_source`/`_resourceType`. Why: HAR's required `status` is written as 0, which reads back as a transport failure.
- Read native app traffic only through `NativeNetworkCapture` (`core/appium-interceptor.ts`), throttling per-command drains to `NATIVE_NETWORK_DRAIN_INTERVAL_MS`; test-end and session-end drains are never throttled. Why: every read returns the whole history, bodies included.
- Keep the page's patched fetch/XHR rows when BiDi serves, and fold each into its driver row (core `NetworkTwinLinker` through `processTracePayload` and `recordNetworkRequests`; Python `network_twins.fold_page_bodies`), matched by `isNetworkTwin` in `shared/src/network-twins.ts`. While a driver serves (`driverServesNetwork`), hold a page row with no driver row yet rather than list it. Why: BiDi rows carry no body, so Selenium and Python, which dropped the page batch, kept none; the service and Nightwatch, which kept it, listed each fetch twice (conformance `one-row-per-browser-request` and `fetch-row-carries-its-body`).
- Fold a redirected call's bodies into two hops: the request body into the hop it was sent as, the response body into the hop that answered it, found by following the `Location` of each followed redirect (301, 302, 303, 307, 308) (`redirectTarget`, `isRedirectHop` in `shared/src/network-twins.ts`; Python `network_twins.pass_response_body`). A hop is the `Location` URL sent within `NETWORK_TWIN_TOLERANCE_MS` of the redirect's answer, and of several redirects waiting on one URL the one answered nearest it takes it. A redirect that re-sends the request body also passes it on (`redirectKeepsBody`: fetch drops it only for a `POST` answered 301 or 302, and for anything answered 303). A redirect passes on once, and stops waiting once the tolerance after its answer has passed. Pass the response body on whichever order the hops arrive in, re-sending the hop that loses it. Python serializes the target as the browser does (`browser_url`), held equal to `new URL` by the `redirectTarget` vectors. Why: the page records one row under the URL it called, so it matched the first hop and listed the landed page's body on the 3xx row, and a replayed rerun then served the final hop with no body. The service names hop rows with a timestamp prefix, so hops are linked by `Location`, not by id.
- Read a page load or form submit's HTML from the browser with a WebDriver BiDi data collector, registered once BiDi capture attaches (core `PageBodies`, service `startPageBodies`, again after `reloadSession`; Python `page_bodies.start`). Keep it to responses whose event names a navigation and that are not a followed redirect (`keepsPageBody` in `shared/src/page-bodies.ts`), read each with `network.getData` and `disown: true`, and list the row again with it. Why: BiDi events never carry a body, so a replayed rerun had nothing to serve a server-rendered page with (conformance `page-row-carries-its-html`). Only page loads are read: a collector keeps every response's data up to `PAGE_BODY_MAX_BYTES` each, and the browser holds what nobody disowns until its own limit evicts it.
- Route every BiDi row through `recordNetworkRequests`, never into `networkRequests` directly. Why: BiDi rebuilds a row from its own map on the response, and a write that skips the linker drops the bodies folded into it. Nightwatch's performance-log rows are written in place, but only without BiDi.
- Read browser-own schemes (`chrome-native:` included) only from `shared/src/browser-schemes.ts`. Why: core's injection gate and the collector's request filter drifted when they kept separate lists.

## Accepted residuals (not regressions)

- A page loaded before the collector registers (the first BiDi attach takes a moment) is listed without its HTML, as is one whose body exceeds `PAGE_BODY_MAX_BYTES` or that a browser without data collectors served.
- A page's HTML arrives a moment after its row closes, so a trace flushed in that window keeps the row without it.
- Without BiDi, a failed patched call reads as `unknown`, not failed.
- Chrome: the log also lists patched fetch/XHR calls, and the ledger can spend on another request to the same URL; the cost is a row's shape, not a request.
- While a driver serves, a page fetch/XHR row whose driver row never matches (a `../` URL, a start more than `NETWORK_TWIN_TOLERANCE_MS` apart) is dropped, so its body is lost.
- A redirected call whose 3xx row carries no `Location` keeps both bodies on the hop it was sent as.
- A separate request to a redirect's `Location` URL, made within `NETWORK_TWIN_TOLERANCE_MS` while the redirect's own next hop has not reached the linker yet, takes the redirect's response body. A fetch with `redirect: 'manual'` whose target the page loads within `NETWORK_TWIN_TOLERANCE_MS` of the 3xx hands its (empty) body to that load.
- A fetch that starts in one test and is drained in the next folds its body into the earlier test's row; a per-test trace already written for that test keeps the row without it.
- A drain before a page's first BiDi event can pass that page's rows once; Nightwatch clears its flags at session rotation, so loads before re-attach can be listed twice.
- Native: no timing (stamped at first read); launch traffic before the listener starts is not listed.
