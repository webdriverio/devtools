import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { REUSE_ENV } from '@wdio/devtools-shared'
import { applyRunnerOptions, splitIntoGroups } from '../src/rerun-groups.js'

const GROUPS = [
  { specFile: '/a.ts', options: { mochaOpts: { grep: 'one$' } } },
  { specFile: '/a.ts', options: { mochaOpts: { grep: 'two$' } } }
]

beforeEach(() => {
  process.env[REUSE_ENV.GROUPS] = JSON.stringify(GROUPS)
})
afterEach(() => {
  delete process.env[REUSE_ENV.GROUPS]
})

describe('splitIntoGroups', () => {
  it('gives each suite a capability of its own, in the array the launcher goes on with', () => {
    const address = { port: 3000, hostname: 'localhost' }
    const caps = [
      { browserName: 'chrome', 'wdio:devtoolsOptions': address },
      { browserName: 'firefox', 'wdio:devtoolsOptions': address }
    ]
    splitIntoGroups(caps)

    expect(
      caps.map((cap) => [cap.browserName, cap['wdio:devtoolsOptions']])
    ).toEqual(
      ['chrome', 'firefox'].flatMap((browser) =>
        GROUPS.map(({ options }) => [
          browser,
          { ...address, runnerOptions: options }
        ])
      )
    )
    expect(caps[0]).toMatchObject({ 'wdio:specs': ['/a.ts'] })
  })

  it('names the spec file where WebdriverIO reads it from W3C capabilities', () => {
    const caps = [
      { alwaysMatch: { browserName: 'chrome' }, firstMatch: [{}] }
    ] as never[]
    splitIntoGroups(caps)
    expect(caps[1]).toMatchObject({
      alwaysMatch: { browserName: 'chrome', 'wdio:specs': ['/a.ts'] }
    })
  })

  it('leaves the capabilities of any other run alone', () => {
    delete process.env[REUSE_ENV.GROUPS]
    const caps = [{ browserName: 'chrome' }]
    splitIntoGroups(caps)
    expect(caps).toEqual([{ browserName: 'chrome' }])
  })
})

describe('applyRunnerOptions', () => {
  it('keeps the rest of the runner options, and replaces a list', () => {
    const config = {
      mochaOpts: { timeout: 1000, grep: 'old' },
      cucumberFeaturesWithLineNumbers: []
    }
    applyRunnerOptions(config, {
      mochaOpts: { grep: 'new' },
      cucumberFeaturesWithLineNumbers: ['/f.feature:4']
    })
    expect(config).toEqual({
      mochaOpts: { timeout: 1000, grep: 'new' },
      cucumberFeaturesWithLineNumbers: ['/f.feature:4']
    })
  })
})
