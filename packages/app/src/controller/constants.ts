import type { LogSource } from '@wdio/devtools-shared'

import type { TraceOpenPhase } from './trace-parse-protocol.js'

export const CACHE_ID = 'wdio-trace-cache'
/** Built with `--mode hosted`: the static trace player, with no backend. */
export const HOSTED_PLAYER = import.meta.env.MODE === 'hosted'
export const TRACE_OPEN_EVENT = 'app-trace-open'
export const TRACE_RUN_SELECT_EVENT = 'app-trace-run-select'
/** Sent up the tree by an action list that just took the selected action, so a row folded over it opens. */
export const ACTION_SHOWN_EVENT = 'app-action-shown'
/** Sent by an action list that just showed a row's name in full, so every other list folds its own. */
export const ROW_REVEALED_EVENT = 'app-row-revealed'
/** Most rows pinned over a tree at once; past it the outer ones fold into the first. */
export const PINNED_ROWS = 3
export const TRACE_FILE_ACCEPT = '.zip,application/zip'
/** The player's dock announces it has built its tabs, then each tab opened since (label as detail). */
export const DOCK_TABS_READY_EVENT = 'app-dock-tabs-ready'
export const DOCK_TAB_CHANGE_EVENT = 'app-dock-tab-change'
/** Opens a dock tab; `linked` matches the label without case and leaves the remembered tab alone, `whenMounted` opens a tab not shown yet once it is, and `key` opens only the tab rendered for it (its `data-key`). A collapsed dock opens with it. */
export const OPEN_DOCK_TAB_EVENT = 'open-dock-tab'
/** Opens the search over the run on screen. */
export const OPEN_SEARCH_EVENT = 'app-open-search'
export const SWITCH_THEME_EVENT = 'app-switch-theme'
export const SHOW_SHORTCUTS_EVENT = 'app-show-shortcuts'
/** Opens a request's detail in the Network tab; the event's detail is the request's id. */
export const SELECT_REQUEST_EVENT = 'select-network-request'
/** Scrolls the Console tab to a line and marks it; the event's detail is its timestamp. */
export const REVEAL_LOG_EVENT = 'reveal-console-line'
/** Opens the selector bar over the replayed page; the event's detail is the selector to try. */
export const TRY_SELECTOR_EVENT = 'app-try-selector'
/** The dock tab that compares a preserved run with its rerun. */
export const COMPARE_TAB = 'Compare'
/** The dock tab that says what failed, opened by the run itself. */
export const ERRORS_TAB = 'Errors'
/** The dock tab a run with no failure shows. */
export const SOURCE_TAB = 'Source'
/** Largest zip `?trace=` downloads; the tab holds the zip, but reads its entries one at a time as they are shown. */
export const TRACE_DOWNLOAD_MAX_BYTES = 512 * 1024 * 1024
/** Bytes of a shown trace's images and bodies kept read; past this the least recently shown are dropped and read again when needed. */
export const TRACE_ENTRY_CACHE_BYTES = 64 * 1024 * 1024
/** How long a `?trace=` download may receive nothing before it is stopped. */
export const TRACE_DOWNLOAD_IDLE_TIMEOUT_MS = 30_000
export const TRACE_OPEN_PHASE_LABEL: Record<TraceOpenPhase, string> = {
  downloading: 'Downloading the trace…',
  reading: 'Reading the file…',
  unpacking: 'Unpacking the archive…',
  building: 'Building the timeline…',
  opened: 'Opened'
}
export const DARK_MODE_KEY = 'darkMode'
export const STUDIO_PANELS_KEY = 'studioPanels'
/** The panels beside the Studio's page start this wide, or this share of the window. */
export const STUDIO_INSPECTOR_WIDTH = 400
export const STUDIO_INSPECTOR_SHARE = 0.27
export const RUN_PARALLEL_KEY = 'runParallel'
/** On `window`, from the run card's button; the detail is a `RunCardAction`. */
export const RUN_CARD_EVENT = 'app-run-card'
/** On `window` when a run of several tests starts: what was recorded of the others stays, so an emptied list does not tell. */
export const SEVERAL_STARTED_EVENT = 'app-several-started'
/** On `window` when another test comes on screen by itself; the detail is its uid. */
export const REVEAL_TEST_EVENT = 'app-test-reveal'
/** On `window` when the backend sees a source file of the run saved. */
export const FILE_SAVED_EVENT = 'app-file-saved'
export const LOG_ICONS: Record<string, string> = {
  log: '›',
  info: 'ⓘ',
  warn: '⚠',
  error: '✕'
}

/** Console-tab badge per log source: short label + style class. */
export const CONSOLE_SOURCE_BADGE: Record<
  LogSource,
  { label: string; class: string }
> = {
  test: { label: 'TEST', class: 'b-test' },
  terminal: { label: 'RUNNER', class: 'b-runner' },
  browser: { label: 'PAGE', class: 'b-browser' }
}
