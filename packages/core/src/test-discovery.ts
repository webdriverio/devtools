import fs from 'node:fs'

/**
 * One test/suite definition discovered in a source file by line-regex scan.
 * Adapter-agnostic shape — both selenium and nightwatch consume this.
 */
export interface TestDefinition {
  kind: 'suite' | 'test'
  title: string
  line: number
}

// Each reads a title in any quote, holding the other two and escaped ones; a method of that name (`/a/.test('a')`) is none.
const suiteRe =
  /(?<![.\w$])(?:describe|suite|context)\s*\(\s*(['"`])((?:\\.|(?!\1)[^\\])+)\1(\s*\+)?/g
const testRe =
  /(?<![.\w$])(?:it|test|specify)\s*\(\s*(['"`])((?:\\.|(?!\1)[^\\])+)\1(\s*\+)?/g
// A title that is a variable, or starts with one: `it(name, run)`.
const variableTestRe =
  /(?<![.\w$]|\bfunction )(?:it|test|specify)\s*\(\s*[A-Za-z_$][\w$.]*\s*[,+]/
// Nightwatch object-export: `'Title': () => { ... }` or `: function () {`
const objRe =
  /^\s*(['"`])((?:\\.|(?!\1)[^\\])+)\1\s*:\s*(?:async\s+)?(?:\([^)]*\)\s*=>|function\s*\()/

const ESCAPED: Record<string, string> = { n: '\n', r: '\r', t: '\t' }

/** The title a source spells with escapes: `caf\\u00e9`, `doesn\\'t`. */
const unescaped = (source: string) =>
  source.replace(
    /\\(?:u\{([\da-f]{1,6})\}|u([\da-f]{4})|x([\da-f]{2})|(.))/gi,
    (_, point, unit, byte, char) => {
      const code = parseInt(point ?? unit ?? byte, 16)
      return char === undefined
        ? code > 0x10ffff
          ? ''
          : String.fromCodePoint(code)
        : (ESCAPED[char] ?? char)
    }
  )

/** What stands for the part of a title the source does not spell. */
const UNSPELLED = '${}'

/** True for a title the source only shapes, as in a loop: `signs in as ${name}`. */
export function isTemplateTitle(title: string): boolean {
  return title.includes('${')
}

const TEMPLATE_PART = /\$\{[^}]*\}?/

const spelled = (template: string) =>
  template.split(TEMPLATE_PART).join('').length

/** Whether a template title could have become this one. */
function couldBecome(template: string, title: string): boolean {
  let from = 0
  const parts = template.split(TEMPLATE_PART)
  for (const [index, part] of parts.entries()) {
    const at = index === 0 ? 0 : title.indexOf(part, from)
    if (at < 0 || !title.startsWith(part, at)) {
      return false
    }
    from = at + part.length
  }
  return title.endsWith(parts[parts.length - 1]!)
}

/**
 * Regex-scan a JS/TS test file for `describe('...')` / `it('...')` style
 * definitions (and Mocha/Jest aliases — `suite`, `context`, `test`,
 * `specify`). Adapters call this from line-based helpers that resolve a
 * call-source `file:line` for the dashboard's TestLens / Actions tab.
 *
 * Set `includeNightwatchObjectStyle` to also match the object-export shape
 * Nightwatch's `--yes` scaffolder generates:
 *
 *     'My test name': () => { ... }
 *     'My test name': async function () { ... }
 *
 * Returns definitions in source order. Unreadable / unparseable files yield
 * an empty array — the dashboard already degrades to `file:0` in that case.
 */
export function findTestDefinitions(
  filePath: string,
  opts: { includeNightwatchObjectStyle?: boolean } = {}
): TestDefinition[] {
  if (!fs.existsSync(filePath)) {
    return []
  }
  let source: string
  try {
    source = fs.readFileSync(filePath, 'utf-8')
  } catch {
    return []
  }

  return definitionsIn(source, opts).map(({ kind, title, line }) => ({
    kind,
    title,
    line
  }))
}

/** `findTestDefinitions` for a source already read; `at` is where in it each one stands. */
export function definitionsIn(
  source: string,
  opts: { includeNightwatchObjectStyle?: boolean } = {}
): (TestDefinition & { at: number })[] {
  const out: (TestDefinition & { at: number })[] = []
  let lineStart = 0

  source.split('\n').forEach((text, index) => {
    const start = lineStart
    lineStart += text.length + 1
    const add = (kind: TestDefinition['kind'], match: RegExpMatchArray) =>
      out.push({
        kind,
        title: unescaped(match[2]!) + (match[3] ? UNSPELLED : ''),
        line: index + 1,
        at: start + (match.index ?? 0)
      })
    const before = out.length
    for (const match of text.matchAll(suiteRe)) {
      add('suite', match)
    }
    for (const match of text.matchAll(testRe)) {
      add('test', match)
    }
    const unspelled = variableTestRe.exec(text)
    if (unspelled) {
      out.push({
        kind: 'test',
        title: UNSPELLED,
        line: index + 1,
        at: start + unspelled.index
      })
    }
    const objMatch =
      opts.includeNightwatchObjectStyle && out.length === before
        ? text.match(objRe)
        : null
    if (objMatch) {
      add('test', objMatch)
    }
  })
  return out
}

/**
 * Convenience: find the line number where a specific test/suite is defined.
 * A title made in a loop is found by the template it came from.
 * Returns null if the file or title isn't found. Used by adapter call-source
 * resolution from hooks where the user's stack frame isn't reachable.
 */
export function findTestLineInFile(
  filePath: string,
  title: string,
  kind: 'test' | 'suite' = 'test'
): number | null {
  const defs = findTestDefinitions(filePath).filter((d) => d.kind === kind)
  const found =
    defs.find((d) => d.title === title) ??
    // The one that spells most of it: a bare variable could become any title.
    defs
      .filter((d) => isTemplateTitle(d.title) && couldBecome(d.title, title))
      .sort((a, b) => spelled(b.title) - spelled(a.title))[0]
  return found?.line ?? null
}
