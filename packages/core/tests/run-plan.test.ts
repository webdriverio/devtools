import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { planOf } from '../src/run-plan.js'

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-plan-'))
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

function write(name: string, source: string): string {
  const file = path.join(dir, name)
  fs.writeFileSync(file, source)
  return file
}

describe('planOf', () => {
  it('counts the tests of each spec file once', () => {
    const file = write(
      'a.spec.ts',
      "describe('A', () => {\n  it('a', run)\n  it('b', run)\n})"
    )
    const missing = path.join(dir, 'gone.spec.ts')
    expect(planOf([file, file, missing])).toEqual({
      files: { [file]: 2, [missing]: 0 }
    })
  })

  it('counts a test in a loop once for each item of the list', () => {
    const file = write(
      'loops.spec.ts',
      `const users: { name: string }[] = [
  { name: 'tom', roles: ['a', 'b'] }, // the first, of two
  { name: 'it, or [not]' },
]
describe('Loops', () => {
  for (const option of ['1', '2', '3']) {
    it(\`picks \${option}\`, run)
  }
  for (const { name } of users) {
    ;['on', 'off'].forEach((state) => {
      it(\`\${name} turns it \${state}\`, run)
    })
  }
  users.forEach((user) => {
    it(user.name, run)
  })
  for (const made of makeSome()) {
    it(\`made \${made}\`, run)
  }
  it('after them', run)
})`
    )
    // 3 + 2 * 2 + 2 + 1 + 1
    expect(planOf([file]).files).toEqual({ [file]: 11 })
  })

  it('counts no test that is commented out, nor one beside a loop with it', () => {
    const file = write(
      'comments.spec.ts',
      `// it('old', run)
/*
it('older', run)
*/
const word = /don't/
const marker = /[/*]/
const half = total / 2 // of [/*]
it('visits https://example.com', run) // it('not this', run)
;[/a/, /b/].forEach((x) => { it(x.source, run) }); it('after', run)`
    )
    expect(planOf([file]).files).toEqual({ [file]: 4 })
  })

  it("counts a feature's steps, with its backgrounds and once per example", () => {
    const file = write(
      'login.feature',
      `Feature: Login
  Background:
    Given I am on the login page

  Scenario: logs in
    When I log in with
      | user | tom |
    Then I see a message
      """
      Then this is text
      Scenario: not one
      """

  Scenario Outline: refuses <user>
    When I log in as <user>
    Examples:
      | user |
      | a    |
      | b    |
    Examples: more
      | user |
      | c    |

  Rule: locked out
    Background:
      Given I am locked out
    Example: waits
      * I wait
`
    )
    // 3 + 3 rows of 2 + 3
    expect(planOf([file]).files).toEqual({ [file]: 12 })
  })
})
