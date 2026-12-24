import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  findTestDefinitions,
  findTestLineInFile
} from '../src/test-discovery.js'

let tmpDir: string

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'test-discovery-'))
})
afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

function write(filename: string, contents: string): string {
  const p = path.join(tmpDir, filename)
  fs.writeFileSync(p, contents, 'utf-8')
  return p
}

describe('findTestDefinitions', () => {
  it('finds describe + it + test + specify with line numbers', () => {
    const p = write(
      'a.spec.ts',
      [
        '',
        "describe('outer', () => {",
        "  it('first', () => {})",
        "  test('second', () => {})",
        "  specify('third', () => {})",
        '})'
      ].join('\n')
    )
    expect(findTestDefinitions(p)).toEqual([
      { kind: 'suite', title: 'outer', line: 2 },
      { kind: 'test', title: 'first', line: 3 },
      { kind: 'test', title: 'second', line: 4 },
      { kind: 'test', title: 'third', line: 5 }
    ])
  })

  it('also accepts suite/context aliases for describe', () => {
    const p = write(
      'a.spec.ts',
      ["suite('s', () => {", "  context('c', () => {})", '})'].join('\n')
    )
    expect(findTestDefinitions(p).map((d) => d.kind)).toEqual([
      'suite',
      'suite'
    ])
  })

  it('reads a title that holds another quote or an escaped one', () => {
    const p = write(
      'a.spec.ts',
      [
        'it("doesn\'t log in", () => {})',
        String.raw`it('doesn\'t log out', () => {})`,
        "it(`is ${ok ? 'open' : 'shut'}`, () => {})"
      ].join('\n')
    )
    expect(findTestDefinitions(p).map((d) => d.title)).toEqual([
      "doesn't log in",
      "doesn't log out",
      "is ${ok ? 'open' : 'shut'}"
    ])
  })

  it('reads the escapes of a title', () => {
    const p = write(
      'a.spec.ts',
      String.raw`it('caf\u00e9 \x41 \u{1F600} a\tb', () => {})`
    )
    expect(findTestDefinitions(p)[0].title).toBe('caf\u00e9 A \u{1F600} a\tb')
  })

  it('marks a title that is put together, or a variable, as a template', () => {
    const p = write(
      'a.spec.ts',
      [
        "it('signs in as ' + name, run)",
        'it(name, run)',
        "it(role + ' signs in', run)",
        'function test(a, b) {}'
      ].join('\n')
    )
    expect(findTestDefinitions(p)).toEqual([
      { kind: 'test', title: 'signs in as ${}', line: 1 },
      { kind: 'test', title: '${}', line: 2 },
      { kind: 'test', title: '${}', line: 3 }
    ])
    expect(findTestLineInFile(p, 'signs in as tom')).toBe(1)
    expect(findTestLineInFile(p, 'admin signs in')).toBe(2)
  })

  it('takes no method of the same name for a definition', () => {
    const p = write(
      'a.spec.ts',
      String.raw`it('has a number', () => { assert(/\d/.test('a1')) })`
    )
    expect(findTestDefinitions(p).map((d) => d.title)).toEqual(['has a number'])
  })

  it('finds every definition of a line', () => {
    const p = write(
      'a.spec.ts',
      "describe('cart', () => { it('adds', add); it('removes', remove) })"
    )
    expect(findTestDefinitions(p)).toEqual([
      { kind: 'suite', title: 'cart', line: 1 },
      { kind: 'test', title: 'adds', line: 1 },
      { kind: 'test', title: 'removes', line: 1 }
    ])
  })

  it('returns empty for missing or unreadable files', () => {
    expect(findTestDefinitions('/nope/missing.ts')).toEqual([])
  })

  it('skips Nightwatch object-style by default', () => {
    const p = write(
      'a.spec.ts',
      ["'my test': () => {},", "'another': async function () {}"].join('\n')
    )
    expect(findTestDefinitions(p)).toEqual([])
  })

  it('includes Nightwatch object-style when opted in', () => {
    const p = write(
      'a.spec.ts',
      ["'my test': () => {},", "'another': async function () {}"].join('\n')
    )
    expect(
      findTestDefinitions(p, { includeNightwatchObjectStyle: true })
    ).toEqual([
      { kind: 'test', title: 'my test', line: 1 },
      { kind: 'test', title: 'another', line: 2 }
    ])
  })
})

describe('findTestLineInFile', () => {
  it('returns the line for a matching test', () => {
    const p = write(
      'a.spec.ts',
      ["it('first', () => {})", "it('second', () => {})"].join('\n')
    )
    expect(findTestLineInFile(p, 'second')).toBe(2)
  })

  it('returns the line for a matching suite when kind=suite', () => {
    const p = write(
      'a.spec.ts',
      ["it('hidden', () => {})", "describe('the suite', () => {})"].join('\n')
    )
    expect(findTestLineInFile(p, 'the suite', 'suite')).toBe(2)
  })

  it('finds a title made in a loop by its template, after an exact one', () => {
    const p = write(
      'a.spec.ts',
      [
        'it(`signs in as ${name} (${role})`, () => {})',
        "it('signs in as root (admin)', () => {})"
      ].join('\n')
    )
    expect(findTestLineInFile(p, 'signs in as tom (editor)')).toBe(1)
    expect(findTestLineInFile(p, 'signs in as root (admin)')).toBe(2)
    expect(findTestLineInFile(p, 'signs in as tom')).toBe(null)
    expect(findTestLineInFile(p, 'signs out')).toBe(null)
  })

  it('returns null when title not found', () => {
    const p = write('a.spec.ts', "it('only', () => {})")
    expect(findTestLineInFile(p, 'missing')).toBe(null)
  })
})
