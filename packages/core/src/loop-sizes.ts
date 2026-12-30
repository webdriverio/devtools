/** A loop over a list the source spells out: where its body starts and ends, and how often that runs. */
export interface LoopSize {
  from: number
  to: number
  times: number
}

const OPENING = '([{'
const CLOSING = ')]}'
const FOR_OF = /\bfor\s*\(\s*(?:const|let|var)\s[^;()]*?\sof\s+/g
const FOR_EACH = /\s*\.forEach\(/y
/** A list that starts a statement, or a name something is called on. */
const LISTED = /(?:^|[;{}])[^\S\n]*(\[|[A-Za-z_$][\w$]*(?=\s*\.forEach))/gm
const NAME = /[A-Za-z_$][\w$]*/y

const COMMENT = /^\/[/*]/
const REGEX = /\/(?![*/])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+\//y
/** What comes before a regular expression, where after a value the slash divides. */
const BEFORE_REGEX = /(?:^|[=(,:[!&|?{};]|\breturn)\s*$/

/** Where the text of a string, comment or regular expression at `at` ends; `at` itself when none starts there. */
function skipText(source: string, at: number): number {
  const char = source[at]
  const next = source[at + 1]
  if (char === '/' && (next === '/' || next === '*')) {
    const end = source.indexOf(next === '/' ? '\n' : '*/', at + 2)
    return end < 0 ? source.length : next === '/' ? end : end + 1
  }
  if (char === '/') {
    const text = matchAt(REGEX, source, at)
    return text && BEFORE_REGEX.test(source.slice(Math.max(0, at - 20), at))
      ? at + text.length - 1
      : at
  }
  if (char !== "'" && char !== '"' && char !== '`') {
    return at
  }
  let end = at + 1
  while (end < source.length && source[end] !== char) {
    if (source[end] === '\n' && char !== '`') {
      // An apostrophe in text, not a string.
      return at
    }
    end += source[end] === '\\' ? 2 : 1
  }
  return end
}

/** The source with its comments blanked out, everything else where it was. */
export function withoutComments(source: string): string {
  let kept = ''
  for (let at = 0; at < source.length; at++) {
    const end = skipText(source, at)
    const text = source.slice(at, end + 1)
    kept += COMMENT.test(text) ? text.replace(/[^\n]/g, ' ') : text
    at = end
  }
  return kept
}

/** The end of the bracket that opens at `open`, and how many parts its commas make. */
function readBracket(
  source: string,
  open: number
): { end: number; parts: number } | undefined {
  let depth = 0
  let parts = 0
  let filled = false
  for (let at = open; at < source.length; at++) {
    const char = source[at]!
    const after = skipText(source, at)
    if (after !== at) {
      filled ||= !COMMENT.test(source.slice(at, at + 2))
      at = after
    } else if (OPENING.includes(char)) {
      filled ||= depth > 0
      depth++
    } else if (CLOSING.includes(char)) {
      depth--
      if (depth === 0) {
        return { end: at, parts: parts + (filled ? 1 : 0) }
      }
    } else if (char === ',' && depth === 1) {
      parts++
      filled = false
    } else if (/\S/.test(char)) {
      filled = true
    }
  }
  return undefined
}

function matchAt(
  pattern: RegExp,
  source: string,
  at: number
): string | undefined {
  pattern.lastIndex = at
  return pattern.exec(source)?.[0]
}

/** The list at `at`, spelled there or in a `const` of that name; `end` is where its mention ends. */
function readList(
  source: string,
  at: number
): { end: number; times: number } | undefined {
  if (source[at] === '[') {
    const list = readBracket(source, at)
    return list && { end: list.end + 1, times: list.parts }
  }
  const name = matchAt(NAME, source, at)
  const declared = name ? source.indexOf(`const ${name}`) : -1
  // Its type may stand in between: `const users: User[] = [`.
  const open = declared < 0 ? -1 : source.indexOf('= [', declared)
  if (!name || open < 0 || /[;\n(]/.test(source.slice(declared, open))) {
    return undefined
  }
  const list = readBracket(source, open + 2)
  return list && { end: at + name.length, times: list.parts }
}

/** The loops of a source over lists it spells out. A list with a spread counts it as one. */
export function findLoops(source: string): LoopSize[] {
  const loops: LoopSize[] = []
  const add = (open: number, times: number) => {
    const body = readBracket(source, open)
    if (body) {
      loops.push({ from: open, to: body.end, times })
    }
  }
  for (const match of source.matchAll(FOR_OF)) {
    const list = readList(source, match.index + match[0].length)
    const body = list && matchAt(/[^\S\n]*\)\s*\{/y, source, list.end)
    if (list && body) {
      add(list.end + body.length - 1, list.times)
    }
  }
  for (const match of source.matchAll(LISTED)) {
    const list = readList(
      source,
      match.index + match[0].length - match[1]!.length
    )
    const call = list && matchAt(FOR_EACH, source, list.end)
    if (list && call) {
      add(list.end + call.length - 1, list.times)
    }
  }
  return loops
}
