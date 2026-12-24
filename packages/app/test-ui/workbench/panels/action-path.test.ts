// The line over the preview naming where the selected action ran.

import type { CommandLog } from '@wdio/devtools-shared'

import '@components/workbench/action-path-bar.js'
import type { DevtoolsActionPath } from '@components/workbench/action-path-bar.js'
import { commandContext, suiteContext } from '@/controller/context.js'
import type { SuiteStatsFragment } from '@/controller/types.js'

import { commandLog } from '../../support/builders.js'
import { mountWithContext, settle } from '../../support/mount.js'
import { shadow, texts } from '../../support/queries.js'

const suite: SuiteStatsFragment = {
  uid: 'login',
  title: 'Login',
  file: '/repo/test/login.e2e.ts',
  tests: [{ uid: 'signs-in', title: 'signs in' }]
}

const click = commandLog({ command: 'click', testUid: 'signs-in' })

async function mountPath(commands: CommandLog[] = [click]) {
  return mountWithContext<DevtoolsActionPath>('wdio-devtools-action-path', [
    { context: suiteContext, value: [{ login: suite }] },
    { context: commandContext, value: commands }
  ])
}

async function select(bar: DevtoolsActionPath, command: CommandLog) {
  window.dispatchEvent(new CustomEvent('show-command', { detail: { command } }))
  await settle(bar)
}

const parts = (bar: DevtoolsActionPath) =>
  texts(bar, 'nav span:not(.sep):not(.hint)')

describe('wdio-devtools-action-path', () => {
  it('follows the run until an action is picked, and says so before the first', async () => {
    const empty = await mountPath([])
    expect(texts(empty, 'nav span.hint')).toEqual([
      'Actions show here as they run'
    ])

    const latest = commandLog({ command: 'getText', testUid: 'signs-in' })
    const bar = await mountPath([click, latest])
    expect(parts(bar)).toEqual(['login.e2e.ts', 'Login', 'signs in', 'getText'])
    await select(bar, click)
    expect(parts(bar)[3]).toBe('click')
  })

  it('says a page load is shown, not the action after it', async () => {
    const bar = await mountPath()

    window.dispatchEvent(new CustomEvent('app-mutation-select'))
    await settle(bar)

    expect(texts(bar, 'nav span.hint')).toEqual(['Page loaded'])
  })

  it('names the file, suite and test the selected action ran in', async () => {
    const bar = await mountPath()

    await select(bar, click)

    expect(parts(bar)).toEqual(['login.e2e.ts', 'Login', 'signs in', 'click'])
  })

  it('drops the path once the action is no longer in the run', async () => {
    const bar = await mountPath([])

    await select(bar, click)

    expect(shadow(bar, 'nav span.hint')).not.toBeNull()
  })

  it('drops the path when a page load is picked instead', async () => {
    const bar = await mountPath()
    await select(bar, click)

    window.dispatchEvent(new CustomEvent('app-mutation-select', { detail: {} }))
    await settle(bar)

    expect(shadow(bar, 'nav span.hint')).not.toBeNull()
  })

  it('keeps the path when the selected running command is replaced by its finished row', async () => {
    const running = commandLog({ command: 'click', testUid: 'signs-in', id: 7 })
    const bar = await mountPath([running])
    await select(bar, running)

    bar.commands = [{ ...running, timestamp: running.timestamp + 50 }]
    await settle(bar)

    expect(parts(bar)).toEqual(['login.e2e.ts', 'Login', 'signs in', 'click'])
  })
})
