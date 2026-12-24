// How a single-file trace report carries its traces: the CLI writes them where the template says, the player in the file reads them back.

/** Where the report template takes its traces. */
export const TRACE_REPORT_SLOT = '<!--traces-->'
/** A type no browser runs: each trace is one inert `<script>` holding its zip as base64. */
export const TRACE_REPORT_TYPE = 'application/x-devtools-trace'
/** The attribute naming the zip the way the player lists it. */
export const TRACE_REPORT_PATH = 'data-path'
/** The template inside the app package's `dist`. */
export const TRACE_REPORT_TEMPLATE = 'report/index.html'
