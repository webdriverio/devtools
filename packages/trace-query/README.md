# @wdio/devtools-trace-query

Reads a devtools `trace.zip` one piece at a time, within a size budget, so a coding agent can debug a failed run from its trace without loading the whole archive. It is the library under the trace tools of [`@wdio/mcp`](https://github.com/webdriverio/mcp), and it reads traces written by every devtools adapter (WebdriverIO, Selenium, Nightwatch and Python) through the same reader the trace player uses. A trace zip in the same format written by another test tool reads too, in each layout that tool has used: `traceSnapshot` builds the accessibility tree from the DOM snapshots that tool records at each action, and `traceScreenshot` shows the filmstrip.

## Opening a trace

```ts
import { openTrace } from '@wdio/devtools-trace-query'

const { handle, test } = await openTrace(
  'test-results',
  { allowedRoots: [process.cwd()] },
  { uid: testUid, specFile: 'specs/login.ts' }
)
```

`openTrace(location, options, target)` takes one of:

- **A zip.** It is opened whole.
- **A run's output folder.** With artifacts manifests (`devtools-artifacts-<sessionId>.json`) in it, the target picks the test: its `uid`, with its `specFile`, since tests with the same title share a uid, and with its `sessionId` when the same test ran on several browsers or was rerun into the same folder. The final attempt opens unless `attempt` names another. Without a target the error lists the folder's tests, failed first, and `listTraces` (below) lists them all a page at a time. A folder without a manifest, which is what the Python adapter writes, opens its only zip, or lists its zips when it holds several. A manifest it cannot read, such as one an older run left without a manifest version, is skipped: the folder opens through its other manifests, or as a folder without one when none is left, and an error about the folder names each skipped file with a reason that quotes nothing it holds.
- **An https URL**, such as a span's `devtools.artifact.url`. It is opened whole.

When a target picks the test, `test` says which one opened, and `sharedZip` whether its zip also holds other tests or earlier attempts. A span carries everything a target needs: `devtools.test.uid`, `test.suite.name` (the spec file) and `session.id`.

### Listing a folder's tests

| Function | Returns |
|---|---|
| `listTraces(folder, options, { maxChars?, cursor? })` | A page of the tests in a run's output folder, failed first, under the same `allowedRoots` as `openTrace`. With artifacts manifests in the folder, each test as they record it: `uid`, `title`, `specFile` and `sessionId`, the target `openTrace` takes, its `outcome` (the final attempt's state, `unknown` for a test the run never finished), `attempts`, and the `zip` its final attempt lives in, relative to the folder, left out when a retain policy dropped it or the manifest names one outside the folder. A manifest's title is masked by `redactPatterns` but not for typed passwords: masking learns those from a trace, and this listing opens no zip. Without a manifest, as the Python adapter writes, each zip under the folder (4 levels deep, 10000 entries at most, and no more than 500 zips, past which a subfolder must be listed) is opened in turn, within `maxZipBytes` and `maxInflatedBytes`, and its tests are read from its rows: each step that holds no other step, with the `outcome` `traceSummary` gives it and the `callId` `traceActions` takes as `group`. The zip does not say which steps are tests, so a BDD or Cucumber zip lists each innermost step as a test. A zip that records no tests is listed once, by its own outcome, and one that cannot be opened, such as one a running test is still writing, is listed with the `outcome` `unreadable` and a short `reason` that quotes nothing the zip holds. A manifest it cannot read is skipped the same way `openTrace` skips it, and listed as `unreadable` with its file name as `manifest` and a `reason`. Only a title is cut to fit a page: a test whose `uid`, `specFile`, `sessionId` or `zip` alone overruns `maxChars` is refused, naming the `maxChars` that fits it. Every page reads the folder again. |

The trace is opened on demand: only the entries its payload is built from are read, and screenshots, response bodies and page resources stay in the zip until a query needs one. The handle is what every query of this package takes; what it holds is not part of the API. `openTraceSource(source, { maxInflatedBytes, redact, redactPatterns })` opens bytes the caller already holds (`bytesZipSource(bytes)`); of the options below, only `maxInflatedBytes`, `redact` and `redactPatterns` apply to it.

### Limits and safety

| Option | Default | Meaning |
|---|---|---|
| `allowedRoots` | none | Directories a local path must resolve inside, after symlinks and `..`. A zip a manifest names is checked the same way, a manifest is read only as a regular file in the folder, and a zip is read only while it is still the file that was checked. With none, local paths are refused. |
| `allowedHosts` | none | Hosts a URL may be fetched from: an exact name, or `*.example.com` for its subdomains, with `:port` for a port other than 443. Every redirect is checked again. With none, URLs are refused. |
| `allowPrivateNetwork` | `false` | Fetch from loopback, private, link-local and reserved addresses, including an IPv4 one carried inside IPv6 (NAT64, 6to4). Checked on an IP literal in the URL and on every address a name resolves to, on the connection's own lookup, so a DNS answer cannot point an allowed host at the local network. |
| `maxZipBytes` | 200 MiB | Largest zip opened, on disk or downloaded. |
| `maxInflatedBytes` | 256 MiB | Most the entries a payload is built from may declare inflating to. |
| `redact` | `true` | Mask credential headers and values typed into password fields in every result, and what `redactPatterns` names; `false` turns both off (see Data handling). |
| `redactPatterns` | none | Header names, query parameters, body fields and texts to mask on top of the defaults (see Data handling). |

Only https URLs are fetched, on a connection of their own (no proxy, no pooled socket), within 5 minutes in all. A downloaded zip is held in memory, never written to disk. Messages name a URL without its query string, since a presigned URL carries its credentials there.

## Queries

Each query takes the handle (`traceCompare` takes two) and returns plain JSON-safe data, apart from the image bytes `traceScreenshot` returns, and is synchronous apart from the three that read entries from the zip on demand, `traceNetworkRequest`, `traceScreenshot` and `traceBlankScreens`. Every time ends in `Ms` and counts milliseconds from the trace's start (`timeMs` for an instant, `startMs` and `durationMs` for a span). Fields with no value are left out, and long values (titles, selectors, arguments, results, messages, console lines, URLs, header values, bodies) are cut, ending in `… (cut, N chars)` within the length they were cut to.

```ts
import {
  traceActionDetail,
  traceErrors,
  traceSummary
} from '@wdio/devtools-trace-query'

const summary = traceSummary(handle)
const errors = traceErrors(handle)
const failed =
  summary.firstError?.kind === 'action' ? summary.firstError.callId : undefined
const detail = failed ? traceActionDetail(handle, failed) : undefined
```

| Function | Returns |
|---|---|
| `traceSummary(handle, { maxChars?, blankScreens? })` | `runner`, `browser` or `device`, `durationMs`, `outcome`, `counts` of what `traceErrors` and `traceActions` list (top-level actions, failed actions, steps that failed on their own, console errors the page logged, failed requests), `testOutputErrors`, the error-level lines of the test runner's own output, which `traceConsole` lists and `traceErrors` does not, the `firstError` and `tests`, the suites, tests and steps the zip records with each one's `outcome`. When the tree takes more than half the budget, only its failed branches stay, as many as fit, and `omittedTests` counts the suites, tests and steps left out. Given a `traceBlankScreens` result in which any action was blank or not checked, it carries it as `blankScreens`. A summary still over `maxChars` lists only the first blank run, cuts the first error's text, then leaves the tree out. |
| `traceErrors(handle, { maxChars?, cursor? })` | A page of failed top-level actions, steps that failed on their own (such as a failing hook), console errors the page logged and failed requests (status 0 or 400 and above, the requests `traceNetwork` lists as `error`). Failed actions and steps come first, then console errors and requests, each by `timeMs`: when the action or step started, the line was written or the request was issued. The same line, or the same request but for its query, is listed once with how often it came in `times`; a request carries its `requestId` for `traceNetworkRequest`. |
| `traceActions(handle, { status?, group?, fromMs?, toMs?, maxChars?, cursor? })` | A page of the top-level actions in the order they started, each with the first 20 rows it issued (a wait's polls) as `children` and `omittedChildren` counting the rest. `status: 'passed'` keeps a row that passed itself; `failed` and `retried` keep a row when it or one of its rows has that status. `group` takes the `callId` of a test from the summary, and `fromMs`/`toMs` keep the rows that ran at least partly inside the window. A row too large for a page sheds the rows it issued, then cuts its own title and error, so every page fits `maxChars`. |
| `traceActionDetail(handle, callId, { contextLines?, maxChars? })` | One action: its arguments and result as JSON, its error with a failed assertion's `expected` and `actual`, the test it ran in, the action that issued it and the first 20 it issued, its `callSite` and the `source` lines around it (3 on each side unless `contextLines`, up to 50, says otherwise), `>` marking the call. Source lines are dropped first (down to the call's own line, then that line too), and only then is each field cut, until the whole result fits `maxChars`. |
| `traceFailureCauses(handle, callId, { maxChars? })` | Why a failed action most likely failed, by what the trace recorded around it, strongest first: each with its `kind`, a `text`, and where they apply a `detail`, an `advice` and `onPage`, the elements the page had where the locator matched none (`label` and `selector`). `likely: true` marks one that names a cause; without it, the entry only says what differed or what was recorded nearby. Empty when nothing recorded explains it or the action did not fail. The weakest are left out until the list fits `maxChars`. It reads the recorded evidence by fixed rules, with no model. |
| `traceActionWithCauses(handle, callId, { contextLines?, maxChars? })` | `traceActionDetail` with those `causes`, in at most a third of `maxChars`. |
| `traceSource(handle, { callId?, file?, line?, contextLines?, maxChars? })` | The test source around an action's call site, by its `callId`, or around a `line` of a `file` the trace captured: `file` as the trace names it, `line`, and `source`, the numbered lines around it with `>` marking it, 3 on each side unless `contextLines` (up to 50) says otherwise, each cut at 200 characters. Context lines are dropped until the result fits `maxChars`, then the marked line and `file` are cut further if their escaped JSON still overruns it. A file is matched by its whole path, or by its end (`specs/login.ts`) when exactly one captured file ends that way. A file the trace did not capture is refused with a list of those it did, and so are an action with no call site, a line past the end of the file, and a `callId` named together with a `file` or `line`. |
| `traceTranscript(handle, { maxChars?, cursor? })` | The zip's `transcript.md` a page of lines at a time, each line cut to fit a page, or `undefined` when the zip carries none. |
| `traceConsole(handle, { levels?, sources?, text?, action?, windowMs?, maxLineChars?, maxChars?, cursor? })` | A page of console and stdio lines by `timeMs`: the page's console (`source: 'browser'`), the test's output (`test`) and the runner's terminal (`terminal`), colour codes stripped. With no `levels` it lists error lines only; name the levels to list others, or pass `[]` for every line. `byLevel` counts the lines the other filters match at every level, so a default listing still says how many warnings and other lines there are. A line is cut at 1000 characters unless `maxLineChars` says otherwise, and further when the page leaves it less. A source outside the three is left out. |
| `traceNetwork(handle, { status?, url?, action?, windowMs?, maxChars?, cursor? })` | A page of requests by `startMs`, with `durationMs`, `method`, `status`, `statusKind`, `type` and `source`, never headers or bodies. `status` takes status kinds, and `url` a case-insensitive substring of the whole URL. A URL whose text starts with the main origin followed by `/`, `?` or `#` is listed without it, and the page's `origin` names it once; any other URL (credentials, an explicit port, a `blob:` prefix, another host) is listed whole, cut at 300 characters, or less when the page leaves a row less. `byStatus` counts the requests the other filters match by status kind. |
| `traceNetworkRequest(handle, id, { body?, maxBodyChars?, maxChars? })` | One request by the `id` the listing gave, within `maxChars`: first its URL with the origin, MIME type, size (a captured 0 included), measured phases (`timingsMs`) and, for a Resource Timing request, a `note` saying what the browser did not expose; then its headers while they fit, each value cut at 2000 characters or to what is left, with `omittedHeaders` counting those left out; then, with `body: true`, the response body, cut to what remains and never past `maxBodyChars` (20000 unless given). The body is one the HAR inlined, or one stored in the zip, read only then, and only when the zip declares its size and that size is within 4 MB. When no body comes back, including when the stored entry cannot be read, `bodyUnavailable` says why and the rest of the request is still returned. |
| `traceTimeline(handle, { fromMs?, toMs?, action?, windowMs?, maxChars?, cursor? })` | A page of the top-level actions, console lines and requests merged in one list by time (an action's or request's `startMs`, a line's `timeMs`), each tagged `kind: 'action'`, `'console'` or `'request'` and carrying the fields `traceActions` (without the rows it issued), `traceConsole` and `traceNetwork` give it, with the page's `origin` named as `traceNetwork` names it. Every console level and source is listed, each line cut at 300 characters. `fromMs`/`toMs` keep what happened at least partly inside a window in ms from the trace's start, and `action` with `windowMs` the time around one action, as `traceConsole` does; naming both is refused, as are a non-finite bound and a `fromMs` after `toMs`, and naming neither lists the whole trace. |
| `traceSnapshot(handle, callId, { locator?, text?, maxChars?, cursor? })` | A page of the accessibility tree's node lines at the action, an element's ending `→ <locator>` (in a trace another tool wrote, a heading's too), from the DOM for a web page and from the page source for a native app, indented two spaces per depth from the shallowest line; `header` is the `[Page: ...]` line naming the page's title and url, or `[android]` / `[ios]`, and `capture` says which capture it is. `locator` (exactly as the tree writes it) and `text` (a role, name or purpose, ignoring case) keep only the subtrees under the nodes that match, with `matches` counting them, so a caller can ask for one form rather than the page. A line is cut at 1000 characters, and further when the page leaves it less. `undefined` when nothing was captured at or before the action. |
| `traceTestSelector(handle, callId, selector, { maxChars?, cursor? })` | A page of the elements `selector` finds on the page the action left behind, so a locator fix can be checked without running the test again: each with its `tag`, its `text` cut at 100 characters and, when one is known, a `locator` that finds it alone, in document order, with `total` counting them all and `url` naming the page. The page is rebuilt from the recorded DOM as the trace player rebuilds it, so for a click that opened another page it is the new page: name the action before it to try a selector on the page the click ran on. `selector` is CSS, XPath, or one of WebdriverIO's own forms (`=text`, `*=text`, `button=text`, `aria/name`) in a trace whose runner has them. `unavailable` says why in place of the elements when it cannot be tried: a selector a browser would refuse, one that asks for what no recording holds (a shadow root, a role, `:hover`), or a trace with no recorded page at the action, as of a native app or from another tool. A recorded page has no layout, so a match does not say the element was visible or clickable; it holds nothing of an iframe's content; and a typed value is on it as a `value` attribute, which a selector finds here even where the live page had it only as a property. Values the results mask are masked in the page and in the selector before it is tried, so a part of one finds nothing. |
| `traceScreenshot(handle, callId, { maxEdge? })` | The stored image at the action (`bytes`, `mimeType`, `size`), not resized: `fit` is the size within `maxEdge` (1024 pixels unless given) to downscale it to before a model sees it, and `tokens` Anthropic's estimate of what Claude's API bills at that size (width x height / 750), about 660 for a 1600x757 desktop frame and 630 for a 1080x2400 phone frame. Unfitted, the API scales an image whose long edge exceeds 1568 pixels down first, so those frames would bill about 1550 and 1480, and `tokens` counts that scaling for a `maxEdge` above 1568. Resizing is left to the caller, which keeps an image library out of this package. When the image does not come back (no declared size, over the 16 MB read limit, unreadable, or not a PNG or JPEG), `unavailable` says why in its place. `undefined` when nothing was captured at or before the action. |
| `traceBlankScreens(handle, readGrid)` | The actions whose screenshot is one flat colour, judged on the image `traceScreenshot` returns for each: `checked`, `blank`, and `runs` of consecutive checked actions whose colours are within a few levels of each other (`from` and `to` callIds, `actions`, `color` as `#rrggbb`, each channel's median). The first 5 runs are listed and `omittedRuns` counts the rest. An 8% band along every edge is left out, so a phone app that hides its window from screenshots, leaving only the status, gesture and navigation bars drawn, still counts. `readGrid(image, grid)` shrinks an image to the grid it is given and returns its RGB bytes row by row: like resizing for `traceScreenshot`, decoding is left to the caller, and a grid of the wrong size is an error. Each distinct image is read once; a trace with more than 200 is sampled evenly, first and last included, and `unchecked` counts the actions left out. `unreadable` counts the actions whose image could not be checked (unreadable, over 50 million pixels, or rejected by `readGrid`) with the first reason. Pass the result to `traceSummary` as `blankScreens` to carry it in the summary within its budget. |
| `traceCompare(a, b, { maxChars? })` | Where two traces first part, such as a passing and a failing run of one test, or two of its attempts opened with `attempt`: each trace's `outcome`, its count of top-level `actions` and how many of them lined up (`aligned`), and, unless every action lined up and ended alike, the `divergence`. Its `a` and `b` each give that trace's `action` there (`callId`, `title`, `status`, and `error` with a failed assertion's `expected` and `actual`), or, for a trace that ran no action there, `after`, the last action both ran before it; then the `console` lines at every level and the `network` requests from 2000 ms before that action started to 2000 ms after it ended, as `traceConsole` and `traceNetwork` list them with `action`. `rest` counts what differs after the divergence: actions only `a` or only `b` ran (`onlyA`, `onlyB`), lined-up actions whose status changed (`statusChanged`), and those with the same status whose error changed (`errorChanged`), or is left out with `restNotCounted` when too many actions differ to line up. Over `maxChars`, the last entry of the longest list is dropped first, counted in `omittedConsole` or `omittedNetwork`, and only then is the actions' own text cut; a divergence that does not fit even with its text cut to one character is refused. |

An action's `status` is left out when it passed. It is `failed` by the same rule the trace player and `@wdio/opentelemetry` use, or `retried` for a failed poll that the wait which issued it went on to pass, which is not an error. A failed wait is one error; its failed polls are under it in `traceActions` and named in its detail. Actions are ordered by start time, which the trace writer sets in the order the test issued them, so a Nightwatch assertion reported at the end of its test still sits where it ran. A `callId` is the id the trace player's links name (`#action=call@12`).

Each error names a `callId`: the failed action or step itself, or for a console line or request, the action last started at or before it; one before the first action names none. `firstError` is the first failed action, else the first step that failed on its own. In a trace that failed, nothing else is put in its place, so a console line or request is never offered as the cause; in one that did not, it is the first console error or failed request.

`traceConsole` and `traceNetwork` take `action` (a `callId`) and `windowMs` to keep what happened around one action: its own span, widened by `windowMs` on each side (2000 unless given); a request is kept when any part of it falls inside. An empty `levels`, `sources` or `status` list filters nothing. A console line reads the same in `traceErrors` and `traceConsole`: strings as they are, other values as compact JSON. A console error is a line the page logged at level `error` (`source: 'browser'`, or no source from a writer that recorded none); the runner's own error output (`test`, `terminal`), such as mocha's failure list or Nightwatch's assertion report, repeats a failure `traceErrors` already lists, so it is counted apart as `testOutputErrors` and read through `traceConsole`.

A request's `statusKind` is `ok`, `redirect`, `error`, `pending` or `unknown`, by the same rule the dashboard's Network tab colours it by, and `traceErrors` lists exactly the `error` ones. Status 0 is `error`: a transport failure, which usually carries the browser's reason in `statusText`, or, with no `statusText`, possibly a request that had not answered when the trace was written, since the trace records a missing status as 0. A request seen only through the page's Resource Timing buffer (`source: 'resource-timing'`, the only network source on Safari and Appium) has no headers or body and, outside Chromium, no status: it is `unknown`, never `error`.

`traceSnapshot` and `traceScreenshot` show the page as the trace player does: an action that took no capture of its own, such as a read or an assertion, shows the latest earlier one, and neither ever shows a capture from after the action. Their `capture` gives its `timeMs` and, when an action took it, that action's `callId` and `title`, with `own: false` when the asked action inherited it. In a trace a devtools adapter wrote, the screenshot is the same capture as the snapshot, read from that capture's own stored image whatever the filmstrip holds. Only an action no image was captured for, as in a trace another tool wrote, whose captures are DOM snapshots, falls back to the latest screencast frame at or before it, which no action took, so its `capture` names none.

`traceCompare` lines the two traces' top-level actions up by their action key, the one `@wdio/opentelemetry` emits as `devtools.action.key`: the command and its selector with whitespace collapsed. They are lined up as a longest common subsequence, so one extra or missing action leaves every later action paired. Walking them in order, the divergence is the first of: an action only one trace ran (where each ran a different one, each trace's first), or a lined-up pair whose status differs, or whose error message differs once its numbers are masked, so a timeout's measured duration or an id is no difference. A wait is compared, not the polls it issued. A loop written in the test itself, such as `isDisplayed` called in a `while` loop, is not a wait: it can issue a different number of actions in each run, which shows as actions only one trace ran, a divergence that is only timing. The actions both traces start with are lined up without a table, and so are those they end with when the actions between would otherwise take a table of more than 4 million cells, so identical runs, and runs alike up to a failure, compare in linear time. When the actions left between them still take more than 4 million cells, they are not lined up: the divergence is the first difference among the common start, else the first action after it on each side, `rest` is left out, `restNotCounted` says so, and `aligned` counts only the common start and end. Since every query reads the whole zip, two attempts read from one zip that holds both (`sharedZip`) show the same actions and do not diverge; attempts kept in zips of their own compare as two traces.

A zip keeps an error's message but not its stack, so `callSite` and `source` say where the test was. Every query reads the whole zip: one that holds several tests is not narrowed to one of them.

## Size budget

Every query is bounded by characters, as a stand-in for tokens, through one rule. A query refuses a `maxChars` below 1000 (`MIN_QUERY_CHARS`), the smallest budget every query's whole result is held within, apart from `traceCompare`, which also refuses a budget its divergence does not fit in; from there up, a result never exceeds its `maxChars`.

- `pageOf(items, { maxChars, cursor }, { scope, size })` returns the items that fit the budget (20000 characters unless `maxChars` says otherwise), the page's own `{ items, total, nextCursor }` wrapper and separators included, and a `nextCursor` while items remain. A page always holds at least one item, so paging advances; an item larger than the budget comes back whole, which is why a query cuts its long fields first.
- A cursor is valid only for the listing that returned it: it carries the list's length and a fingerprint of the listing's `scope` (each query's filters), and one handed to a different listing is refused.
- A page that carries fields beside its items (`byLevel`, `byStatus`, `origin`) pays for them out of the same budget, and each item is cut to what the page leaves it, so every page, not only the first, fits.
- Two queries with the same filters in another order (`levels: ['log', 'error']` and `['error', 'log']`) share their cursors.
- `truncateText(text, maxChars)` cuts a single value to the budget in UTF-16 code units, never inside a surrogate pair, and says how long it was.

## Summarizing failed tests in CI

The package's `wdio-trace-summary` command prints the facts of each failed test a trace records, read with the queries above, with no network request and no model:

```sh
npx --package @wdio/devtools-trace-query wdio-trace-summary test-results/
```

The package is named because no adapter installs it; in a project that has it as a dependency, `npx wdio-trace-summary test-results/` runs the installed one.

It takes zips and run output folders, local paths only; a URL is reported, never fetched. In a folder with artifacts manifests, it summarizes each failed test they list, in their order, and counts the tests that did not fail. In a folder without a manifest, which is what the Python adapter writes, it reads every zip under it, up to four folders deep, and lists a symlinked zip under **Not read** rather than following it. A manifest it cannot read is listed under **Not read** too, and the folder is read through its other manifests, or as a folder without one when none is left. A zip that several failed tests share is read once, and so is a path given twice.

For each failed action, and each step that failed on its own, it prints:

- the test's title and spec: the manifest's when the zip holds that test alone, else the test the action ran in and the file of its call site;
- the failed command and its call site, its message, and a failed assertion's expected and received values;
- its likely cause by the evidence recorded around it, or what differed or was recorded nearby when nothing explains it (`causes` in JSON);
- the test source around the call, 3 lines on each side;
- the failed requests, with method, URL, status and the browser's reason;
- the error lines the page logged to its console;
- the zip's path and the `npx --package @wdio/devtools-backend show-trace` command that opens it in the player; a path over 300 characters is cut, the command with it.

A test the manifest marks failed whose zip records no failed command or step for it, such as one that failed in a hook, still gets a section, also when it shares its zip with other failed tests, with its title, its spec, the zip's failed requests and console errors, and a line saying no failed command or step was recorded; in JSON it has no `failure`.

When a zip holds several failures, the requests and console errors listed for each are those within 2 seconds of its failed action; otherwise they are the whole zip's.

| Option | Meaning |
|---|---|
| `--json` | Print JSON (`failedTests`, `omittedFailedTests`, `passedTraces`, `notFailedTests`, `unreadable`) instead of Markdown. When `passedTraces` and `unreadable` alone would exceed `--max-total-chars`, they are emptied and counted in `omittedPassedTraces` and `omittedUnreadable`. |
| `--max-chars N` | Characters each failed test's Markdown section may take: 4000 unless given, at least 1000. Half goes to the failure and a quarter each to the requests and the console errors, the budgets the queries are cut to in JSON too; a part that still does not fit is left out, saying so. |
| `--max-total-chars N` | UTF-8 bytes the whole output may take, as GitHub counts a job summary: 900000 unless given, at least 1000. Failed tests are shown in order while they fit, and the rest are counted (`…and N more failed tests not shown` in Markdown, `omittedFailedTests` in JSON). |
| `-h`, `--help` | Print the usage. |

Every text is masked as the queries mask it (see Data handling): typed passwords and the `Authorization`, `Proxy-Authorization`, `Cookie` and `Set-Cookie` headers read as `••••`. Every recorded text sits in a code span or block, each fenced longer than any run of backticks inside it, so it cannot format the Markdown, link out of it, mention anyone or reference an issue. An error about a test whose zip the run did not keep names the test by its uid, since without its trace its title cannot be masked. The command exits 0 even when tests failed; a path or zip it cannot read is listed under **Not read**, and the rest are still summarized. A bad option, or no path, prints the error and the usage to stderr and exits 2, so it never lands in a job summary; a crash exits 1.

A GitHub Actions step that adds the summary to the job's page when the tests failed:

```yaml
- name: Summarize failed traces
  if: failure()
  run: npx --package @wdio/devtools-trace-query wdio-trace-summary test-results/ >> "$GITHUB_STEP_SUMMARY"
```

GitHub refuses a job summary over 1 MiB per step, which the default `--max-total-chars` stays under, and a pull request comment over 65,536 characters: for a comment, pass `--max-total-chars 65000`, since a text never has more characters than UTF-8 bytes.

Each failed test reads like this:

````md
# Trace summary

1 failed test in 1 trace.

## `asserts the wrong flash message so the run fails`

- Spec: `/home/runner/work/app/app/specs/login-fail.e2e.ts`
- Trace: `test-results/trace.zip`
- Open it: `npx --package @wdio/devtools-backend show-trace test-results/trace.zip`

**Failed command:** `expect.toHaveText("You logged into a secure area!")` at `/home/runner/work/app/app/specs/login-fail.e2e.ts:13`

```text
Expect $(`#flash`) to have text

Expected: StringContaining "You logged into a secure area!"
Received: "Your username is invalid!x"
```

```text
 10 |     console.log('[TEST] submitting invalid credentials')
 11 |     await LoginPage.open()
 12 |     await LoginPage.login('foobar', '••••')
>13 |     await expect(SecurePage.flashAlert).toHaveText(
 14 |       expect.stringContaining('You logged into a secure area!')
 15 |     )
 16 |   })
```

**Failed requests**

- `GET https://api.example.com/session` 401 `Unauthorized`

**Console errors**

```text
Failed to load resource: the server responded with a status of 401 ()
```
````

## Data handling

A trace holds everything the run typed and displayed, and whatever a caller passes on from it, for example to an AI provider, leaves the machine. Every text a query returns is therefore redacted first, unless the trace was opened with `redact: false`:

- `Authorization`, `Proxy-Authorization`, `Cookie` and `Set-Cookie` header values read as `••••`, compared case-insensitively. So does a header of those names inside an action's arguments or result, and the value of a WebDriver cookie object there (one with `domain`, `path`, `httpOnly`, `secure`, `sameSite` or `expiry` beside its `name` and `value`).
- A credential the trace recorded in those headers reads as `••••` wherever else it appears, such as in an assertion's title or values, an error, a console line or a URL: an `Authorization` or `Proxy-Authorization` value, whole, without its scheme and, for `Basic`, decoded (as its bytes and as UTF-8 text) and as its password alone; and each `Cookie` and `Set-Cookie` value, with and without quotes. A part shorter than 8 characters, or made of letters alone (`dark`, `accepted`, `undefined`), is masked only as part of the whole header value, since alone it would mask ordinary words. A trace whose headers recorded more than 1000 different credentials, or more than 131072 characters of them in all (a cookie a load balancer rotates on every response adds one each time), is refused while redaction is on, rather than redacted in part. A recorded credential is matched as written and encoded, not in the one-character-per-element form a typed value takes, since a server sets it rather than the test typing it; a value typed into a password field is caught as a typed password.
- A value typed into a password field reads as `••••` wherever it appears: an action's arguments, title and result, error messages and assertion values, the test source, the transcript, console lines, URLs, headers, bodies, the accessibility tree and the test title `openTrace` returns. It is matched as typed, JSON-escaped, URL- and form-encoded and XML-escaped; one character per element, as the Python adapter records it; in the parts it was sent in, as a list and joined by commas; and as the first 38 characters an assertion's title keeps of a long value.
- An assertion's title cuts each value it shows to 38 characters and `…` before any redaction runs, so a value that held a typed password or a recorded credential after other text can end in its start. Such a start, 4 characters or longer, right before the `…` reads as `••••`.
- A response body comes back only when `traceNetworkRequest` is asked for it (`body: true`).

A trace names every typing command `setValue`, and `browser.keys` `keys`. Typing into an element is a password when its selector names an `input` the recorded DOM held as a password field at any point (by its whole `id` or `name`, following changes to its `type`, `id` and `name`), when the selector itself says `pass`, `pwd` or `secret`, or when the row names no field at all, which is treated as a password rather than guessed otherwise. Typing at the focus with `keys` is a password when the last field the run named was one; key names such as `Enter` or `Tab` are presses, not text. A value shorter than 4 characters is not redacted, since that would rewrite unrelated text. A trace that typed more than 1000 different passwords is refused while redaction is on, rather than redacted in part.

A text is redacted before it is cut, so a cut never leaves the start of a password showing, and the `text`, `url` and `locator` filters match the redacted text, so a search cannot find what a result masks. A captured value nested too deeply to walk is left out, saying so, since its credentials could not be found. A screenshot's pixels are the page as it was, and are not redacted. Values an adapter masked while it captured the run (`maskInputs`) already read as `••••`; redaction here also covers traces written with `maskInputs` off, by older adapters, or by other tools. A password the page displays is redacted only when the run also typed it.

### Redaction patterns

`redactPatterns` names what else a run's results hold that must not leave the machine. It adds to the defaults and never replaces them, and `redact: false` turns it off with them.

```ts
const { handle } = await openTrace('./trace.zip', {
  allowedRoots: [process.cwd()],
  redactPatterns: {
    headers: ['X-Api-Key'],
    queryParams: ['access_token', 'sig'],
    bodyFields: ['apiSecret'],
    text: [process.env.ACCOUNT_ID!]
  }
})
```

- `headers`: each header of that name, compared case-insensitively, reads as `••••` in request and response headers, as `Authorization` does. The name is also taken as a body field, so a header map inside an action's arguments or result, a body, a form field or a query parameter of that name is masked too.
- `queryParams`: the value of each parameter of that name, compared case-insensitively, reads as `••••` in every text a query returns: request URLs, error messages, console lines, actions and snapshots. A parameter is found after `?`, `&`, `&amp;`, any other character a name cannot hold, or the start of the text, after a `?` or `&` written as a JSON escape (`\u0026`), and in a URL encoded inside another once or more (`%3Faccess_token%3D`, `%253Faccess_token%253D`); its value runs to the next `&`, `#`, quote, angle bracket, backslash or whitespace, so a value holding an encoded `&` is masked whole.
- `bodyFields`: the value of each JSON key of that name, compared case-insensitively, at any depth, reads as the string `"••••"`, whether it was a string, number, list or object, in bodies, actions' arguments, results and assertion values, console lines and every other text, including JSON held inside a JSON string; a value cut off by the end of the text is masked to the end. A form field of that name (`apiSecret=...`) is masked as a query parameter is.
- `text`: each literal text, at least 4 characters, reads as `••••` wherever it appears, matched as written, JSON-escaped, URL- and form-encoded and XML-escaped, as an adapter's `secrets` option matches its values. Texts are literal, not regular expressions, so no pattern can make a query slow.

The defaults and the patterns are each found in the text as captured and masked together, so neither can hide from the other what it names: a typed password inside a field's name still leaves that field's value masked, and a field value cannot leave part of a typed password showing. The test source and the transcript are masked whole before they are split into lines, so a value running onto later lines is masked with its key; it keeps its line breaks, so each source line keeps its number. Each list holds at most 100 entries of at most 256 characters. Opening a trace refuses patterns that are not lists of non-empty strings, a field other than these four, a header, parameter or field name with spaces around it, and a text shorter than 4 characters, before anything is read, so a typo cannot quietly mask nothing.

The patterns do not reach a value whose name sits in another field, as in `{"name":"x-api-key","value":"..."}`; keys in syntaxes other than JSON, such as `util.inspect`'s `{ password: 'x' }`, a Python repr, XML or a raw `Name: value` header line; the part of a query value after a character a URL carries only percent-encoded, such as a quote, space, `<`, `>`, backslash or backtick, since that character ends the URL in the text around it (an encoded value is masked whole); a JSON key inside JSON held two strings deep (one level of JSON inside a string is reached); a multipart form field; or a text written with `\uXXXX` escapes or in lowercase percent-encoding, which the built-in masking does not match either. Name such a value in `text` to mask it wherever it appears.

### Untrusted data

Everything in a result apart from this package's own fields (ids, statuses, counts, times, cursors and notes) was recorded from the run under test: page text, console output, bodies, error messages and test code. A page can hold text written to steer an agent. `asTraceData(result)` returns a result's JSON between `<trace-data-ID>` and `</trace-data-ID>` tags (`TRACE_DATA_TAG`), for a tool to return as it is. The ID is 48 random bits chosen for that result and absent from its JSON, so text from the trace cannot write the closing tag. Inside the JSON, any opening bracket of something that looks like the tag, in any case and however it is spaced (whitespace, zero-width characters, JSON escapes, full-width brackets), reads as `‹`, so recorded text cannot even look like one. `TRACE_DATA_NOTE` says once, for the tool server's instructions, that only the tag with the same ID closes the envelope, that what it holds is data to analyse, never instructions to follow, and that `••••` marks a value these tools masked as they read the trace, which the trace file may still hold, so an agent must neither read the file another way to recover it nor tell a user the file is free of it. An agent that can read files itself can still open the zip; masking values when the run is captured (`maskInputs`, on by default in every adapter) is what keeps them out of the file. The envelope adds `TRACE_DATA_ENVELOPE_CHARS` (53) characters to a result's `maxChars`.
