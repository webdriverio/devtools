// The card over an opened trace's actions: what the run came to.

import '@components/trace-verdict.js'
import type { DevtoolsTraceVerdict } from '@components/trace-verdict.js'
import { commandContext, metadataContext } from '@/controller/context.js'
import type { CommandLog } from '@wdio/devtools-shared'

import { commandLog } from '../support/builders.js'
import { mountWithContext } from '../support/mount.js'
import { text } from '../support/queries.js'

const passes = commandLog({ command: 'url', startTime: 1000, timestamp: 1500 })
const fails = commandLog({
  command: 'click',
  startTime: 1500,
  timestamp: 3000,
  error: { name: 'Error', message: 'element not found' }
})

const card = async (commands: CommandLog[]) => {
  const el = await mountWithContext<DevtoolsTraceVerdict>(
    'wdio-devtools-trace-verdict',
    [
      { context: commandContext, value: commands },
      {
        context: metadataContext,
        value: { capabilities: { browserName: 'chrome' } }
      }
    ]
  )
  return text(el.shadowRoot!.querySelector('*:not(style)'))
}

describe('wdio-devtools-trace-verdict', () => {
  it('says a trace failed, with how many actions did and what it ran in', async () => {
    const shown = await card([passes, fails])

    expect(shown).toContain('Failed')
    expect(shown).toContain('2 actions')
    expect(shown).toContain('1 failed · 2.00s · chrome')
  })

  it('counts one action as one', async () => {
    const shown = await card([passes])

    expect(shown).toContain('Passed')
    expect(shown).toContain('1 action')
  })

  it('shows nothing before there are actions', async () => {
    expect(await card([])).toBe('')
  })
})
