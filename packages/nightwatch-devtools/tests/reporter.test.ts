import { describe, expect, it } from 'vitest'

import { SuiteManager } from '../src/helpers/suiteManager.js'
import { TestReporter } from '../src/reporter.js'
import type { TestStats } from '../src/types.js'

describe('the test tree', () => {
  it('keeps two files apart that each have a test of the same name', () => {
    const reporter = new TestReporter(
      () => {},
      () => undefined
    )
    const suites = new SuiteManager(reporter)
    const [login, menu] = ['Login', 'Menu'].map((title) => {
      const suite = suites.getOrCreateSuite(title, title, null, ['opens'])
      reporter.onTestStart(suite.tests[0] as TestStats)
      return suite
    })

    const uids = [login, menu].map((suite) =>
      suite.tests.map((test) => (test as TestStats).parent)
    )
    expect(uids).toEqual([[login.uid], [menu.uid]])
  })
})
