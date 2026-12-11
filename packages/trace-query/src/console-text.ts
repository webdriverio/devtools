import { LOG_SOURCES, stripAnsi, type ConsoleLog } from '@wdio/devtools-shared'

// A string reads as itself and anything else as compact JSON, which is how a value a page logged reads apart from text; one with no JSON form (a function, a symbol) falls back to its own text.
function argText(arg: unknown): string {
  return typeof arg === 'string' ? arg : (JSON.stringify(arg) ?? String(arg))
}

/** A console or stdio line as one string, without terminal colour codes or surrounding whitespace. */
export function consoleText(log: ConsoleLog): string {
  return stripAnsi(log.args.map(argText).join(' ')).trim()
}

/** Whether a line came from the page under test rather than the test runner's own output. A line with no source, from a writer that recorded none, counts as the page's. */
export function isPageLine(log: ConsoleLog): boolean {
  return log.source === undefined || log.source === LOG_SOURCES.BROWSER
}

/** An error-level console line the page logged: what the errors query and the summary count as a console error. */
export function isPageError(log: ConsoleLog): boolean {
  return log.type === 'error' && isPageLine(log)
}
