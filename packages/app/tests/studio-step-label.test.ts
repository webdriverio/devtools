import type { CommandLog } from '@wdio/devtools-shared'
import { describe, expect, it } from 'vitest'

import { stepText } from '../src/components/studio/step-label.js'

const command = (overrides: Partial<CommandLog>) =>
  ({ args: [], timestamp: 0, ...overrides }) as CommandLog

describe('stepText', () => {
  it("tells an assertion's values apart from its name", () => {
    const row = command({
      command: 'expect.toHaveText',
      title: 'expect.toHaveText("You (really) logged in")'
    })
    expect(stepText(row)).toBe('Expect.toHaveText "You (really) logged in"')
  })

  it('leaves any other command as the lists name it', () => {
    expect(stepText(command({ command: 'click', selector: '#login' }))).toBe(
      'click #login'
    )
    expect(stepText(command({ command: 'getTitle' }))).toBe('getTitle')
  })
})
