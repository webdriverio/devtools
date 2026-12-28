import { describe, expect, it } from 'vitest'
import type { CommandLog } from '@wdio/devtools-shared'

import { buildFailurePrompt } from '../src/components/workbench/failure-prompt.js'

const SPEC = '/repo/specs/login.e2e.ts'
const source = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join('\n')

const step = (title: string, timestamp: number): CommandLog => ({
  command: 'click',
  title,
  args: [],
  timestamp
})

const failed: CommandLog = {
  ...step('Element.click("#login")', 3),
  callSource: `${SPEC}:20:7`,
  error: { name: 'Error', message: 'element not found' },
  snapshotText: '- button "Log in"'
}

const prompt = (overrides: Partial<Parameters<typeof buildFailurePrompt>[0]>) =>
  buildFailurePrompt({
    failed,
    clues: [],
    commands: [step('open page', 1), step('type name', 2), failed],
    sourceOf: (file) => (file === SPEC ? source : undefined),
    ...overrides
  })

describe('buildFailurePrompt', () => {
  it('names the failure, its place and the steps that led to it', () => {
    const text = prompt({
      commands: [step('open page', 1), failed, step('after it', 4)]
    })

    expect(text).toContain(`Element.click("#login") at ${SPEC}:20:7`)
    expect(text).toContain('element not found')
    expect(text).toContain(
      '1. open page\n2. Element.click("#login")  <- failed'
    )
    expect(text).not.toContain('after it')
  })

  it('lists the steps before a failed check that a wait made', () => {
    const wait = { ...step('waitUntil', 2), id: 7 }
    const poll = { ...step('poll', 2), parentId: 7 }
    const check = { ...failed, parentId: 7 }
    const text = prompt({
      failed: check,
      commands: [step('open page', 1), wait, poll, check]
    })

    expect(text).toContain(
      '1. open page\n2. waitUntil\n3. Element.click("#login")  <- failed'
    )
  })

  it('marks the failing line among the lines around it', () => {
    const text = prompt({})

    expect(text).toContain('> 20 | line 20')
    expect(text).toContain('  12 | line 12')
    expect(text).toContain('  28 | line 28')
    expect(text).not.toContain('| line 11\n')
    expect(text).not.toContain('| line 29')
  })

  it('leaves out the source it does not have', () => {
    expect(prompt({ sourceOf: () => undefined })).not.toContain('Test source')
  })

  it('writes each clue with its advice and locators', () => {
    const text = prompt({
      clues: [
        {
          kind: 'missing-element',
          weight: 90,
          headline: 'Nothing matched #login.',
          advice: 'Check the locator.',
          suggestions: [{ label: 'button "Log in"', selector: 'aria/Log in' }]
        }
      ]
    })

    expect(text).toContain(
      '- Nothing matched #login. Check the locator. On the page instead: button "Log in" (aria/Log in).'
    )
  })

  it('cuts a long page and says so', () => {
    const text = prompt({
      failed: { ...failed, snapshotText: 'x'.repeat(9000) }
    })

    expect(text).toContain('[cut]')
    expect(text.length).toBeLessThan(8000)
  })
})
