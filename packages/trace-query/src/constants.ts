/** Characters a result holds when its caller names no budget; a rough stand-in for tokens. */
export const DEFAULT_MAX_CHARS = 20_000

/** The smallest budget a query accepts: below it a summary's own fields, or one error with its message, cannot fit, so the limit could not hold. */
export const MIN_QUERY_CHARS = 1_000

/** A location that names a scheme, which `openTrace` fetches rather than reads from disk. */
export const URL_SCHEME = /^[a-z][a-z\d+.-]*:\/\//i

/** Characters each failed test's section of `wdio-trace-summary` takes unless `--max-chars` says otherwise. */
export const DEFAULT_SUMMARY_CHARS = 4_000

/** UTF-8 bytes the whole `wdio-trace-summary` output takes unless `--max-total-chars` says otherwise: under GitHub's 1 MiB limit for a job summary. */
export const DEFAULT_SUMMARY_TOTAL_CHARS = 900_000

const MIB = 1024 * 1024

/** Largest zip opened, on disk or downloaded; a trace is usually a few megabytes. */
export const DEFAULT_MAX_ZIP_BYTES = 200 * MIB

/** Most the entries a trace's payload is built from may declare inflating to, below the reader's own ceiling. */
export const DEFAULT_MAX_INFLATED_BYTES = 256 * MIB

export const MAX_REDIRECTS = 5

/** Longest a download may go without receiving anything. */
export const DOWNLOAD_IDLE_TIMEOUT_MS = 60_000

/** Longest a whole download may take, however steadily it trickles. */
export const DOWNLOAD_DEADLINE_MS = 300_000

/** Largest artifacts manifest read; a run of thousands of tests writes a few megabytes. */
export const MAX_MANIFEST_BYTES = 32 * 1024 * 1024

/** Folder entries visited while looking for zips without a manifest. */
export const MAX_FOLDER_ENTRIES = 10_000

/** Zips a folder without a manifest is searched to, and how many an error lists. */
export const MAX_FOLDER_DEPTH = 4
export const MAX_LISTED = 20

/** Zips a listing of a folder without a manifest opens, on every page: 200 small zips take about half a second. */
export const MAX_LISTED_ZIPS = 500

/** Characters of an action title in a list; a Python row's title can carry a whole element reference. */
export const MAX_TITLE_CHARS = 100

/** Characters of a message, URL or value in a list item, where many items share the budget. */
export const MAX_LIST_TEXT_CHARS = 300

/** Characters a row's or a summary's own text is cut to once there is nothing else left to shed. */
export const MIN_TEXT_CHARS = 60

/** Source lines shown on each side of an action's call site unless the caller names another count. */
export const DEFAULT_SOURCE_CONTEXT_LINES = 3

/** The most source lines a caller may ask for on each side of a call site. */
export const MAX_SOURCE_CONTEXT_LINES = 50

/** Characters of one source line, so a minified file cannot fill a result. */
export const MAX_SOURCE_LINE_CHARS = 200

/** How an action ended. */
export const ACTION_STATUS = {
  PASSED: 'passed',
  FAILED: 'failed',
  RETRIED: 'retried'
} as const

/** What a listed error is. */
export const TRACE_ERROR_KIND = {
  ACTION: 'action',
  STEP: 'step',
  CONSOLE: 'console',
  REQUEST: 'request'
} as const

/** Rows an action row or detail lists among those it issued, so one wait with many distinct calls stays within a page. */
export const MAX_LISTED_CHILDREN = 20

/** What each paged listing is, as its cursor's scope. */
export const PAGE_SCOPE = {
  ACTIONS: 'actions',
  CONSOLE: 'console',
  ERRORS: 'errors',
  LIST: 'list',
  NETWORK: 'network',
  SELECTOR_TEST: 'selector-test',
  SNAPSHOT: 'snapshot',
  TIMELINE: 'timeline',
  TRANSCRIPT: 'transcript'
} as const

/** Characters each field of an action's detail is cut to, tried in turn until the whole detail fits its budget. */
export const DETAIL_TEXT_STEPS = [2_000, 1_000, 500, 250, 120, 60] as const

/** Milliseconds either side of an action that a listing around it covers when the caller names none. */
export const DEFAULT_ACTION_WINDOW_MS = 2_000

/** Levels a console listing keeps when its caller names none: the lines that most often explain a failure. */
export const DEFAULT_CONSOLE_LEVELS = ['error'] as const

/** Characters a console line keeps by default: a stack trace's head, without one line filling a page. */
export const DEFAULT_CONSOLE_LINE_CHARS = 1_000

/** Characters a URL or a header value keeps in one request's detail. */
export const DETAIL_VALUE_MAX_CHARS = 2_000

/** A stored response body larger than this is reported by size and not inflated. */
export const MAX_BODY_BYTES = 4 * 1024 * 1024

/** Characters one line of an accessibility snapshot keeps, so one long name or locator cannot fill a page. */
export const MAX_SNAPSHOT_LINE_CHARS = 1_000

/** Characters a snapshot's header keeps: the page's title and url. */
export const MAX_SNAPSHOT_HEADER_CHARS = 300

/** Longest side a screenshot is fitted to when its caller names none: a 1600x757 desktop frame then bills about 660 tokens. */
export const SCREENSHOT_MAX_EDGE = 1024

/** A stored screenshot larger than this is reported by size and not read: a capture is about 2 MB, and a full-page 4K PNG stays well under it. */
export const MAX_SCREENSHOT_BYTES = 16 * 1024 * 1024

/** Pixels per token in Anthropic's estimate of what Claude's API bills for an image (width x height / 750). */
export const IMAGE_PIXELS_PER_TOKEN = 750

/** Longest side Claude's API scales an image down to before billing it, so a fit larger than this costs what this size does. */
export const API_IMAGE_MAX_EDGE = 1568

/** Typed passwords one trace may teach the redactor: each adds about ten patterns, and a real run types a handful, so a trace typing more is refused while redaction is on rather than redacted in part. */
export const MAX_TYPED_PASSWORDS = 1_000

/** Entries one list of `redactPatterns` may hold, and the characters each may take: every entry joins one search that runs over each returned text. */
export const MAX_REDACT_PATTERNS = 100
export const MAX_REDACT_PATTERN_CHARS = 256

/** Characters of text whose redacted form one opened trace remembers, so paging a listing does not redact the whole trace again. */
export const REDACTION_CACHE_CHARS = 32 * 1024 * 1024

/** Characters one page's nested elements hold, each counted as a text of its own, for the page to be scanned for values to mask; past it the page is not answered from. */
export const MAX_RUN_CHARS = 32 * 1024 * 1024

/** Shortest recorded header value treated as a credential: a session id or token is long, while a short one would mask ordinary words. */
export const MIN_CREDENTIAL_CHARS = 8

/** Different credential values one trace's headers may teach the redactor, and their characters in all: a rotating cookie adds one per response, and a few thousand of them make a pattern too large to compile, so a trace past either is refused while redaction is on rather than masked in part. */
export const MAX_RECORDED_CREDENTIALS = 1_000
export const MAX_RECORDED_CREDENTIAL_CHARS = 128 * 1024

/** Cells along a screenshot's long side when it is checked for a blank screen; the short side gets half. */
export const BLANK_GRID_LONG_EDGE = 48

/** Share of the grid left out along every edge: a phone's status, gesture and navigation bars stay drawn over a blank app. */
export const BLANK_EDGE_BAND = 0.08

/** Most a cell's channel may differ from the screen's colour; one line of text in a cell moves its average further. */
export const BLANK_CELL_TOLERANCE = 4

/** Distinct images checked for a blank screen, spread evenly over the trace, so a long one still opens in seconds. */
export const MAX_BLANK_CHECK_IMAGES = 200

/** Pixels an image may have to be checked for a blank screen: a phone frame has about 3 million, a tall full-page capture tens of millions. */
export const MAX_BLANK_CHECK_PIXELS = 50_000_000

/** Runs of blank screens listed; past it they are counted. */
export const MAX_BLANK_RUNS = 5
