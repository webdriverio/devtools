import { describe, expect, it } from 'vitest'

import {
  DEFAULT_CAPABILITIES,
  FRAMEWORK_CAPABILITIES,
  configPathOf,
  isWatchOn,
  resolveRunCapabilities,
  runnerOf,
  runPayload
} from '../src/run-capabilities.js'
import type { Metadata } from '../src/types.js'

const metadata = (fields: Partial<Metadata>): Metadata =>
  ({ type: 'testrunner', ...fields }) as Metadata

describe('runnerOf', () => {
  it('prefers the typed runner and falls back to the option', () => {
    expect(
      runnerOf(metadata({ runner: 'mocha', options: { framework: 'x' } }))
    ).toBe('mocha')
    expect(runnerOf(metadata({ options: { framework: 'nightwatch' } }))).toBe(
      'nightwatch'
    )
    expect(runnerOf(undefined)).toBeUndefined()
  })
})

describe('isWatchOn', () => {
  it('is on unless the config says false', () => {
    const of = (watch?: boolean) => isWatchOn(metadata({ options: { watch } }))
    expect([isWatchOn(undefined), of(), of(true)]).toEqual([true, true, true])
    expect(of(false)).toBe(false)
  })
})

describe('resolveRunCapabilities', () => {
  it('lets a declaration override the defaults field by field', () => {
    expect(
      resolveRunCapabilities(
        metadata({
          runner: 'mocha',
          options: { runCapabilities: { canRunAll: false } }
        })
      )
    ).toEqual({ ...DEFAULT_CAPABILITIES, canRunAll: false })
  })

  it("falls back to the runner's defaults, whatever the case of its id", () => {
    expect(
      resolveRunCapabilities(
        metadata({ options: { framework: 'Nightwatch-Cucumber' } })
      )
    ).toEqual(FRAMEWORK_CAPABILITIES['nightwatch-cucumber'])
  })

  it('falls back to the global defaults for an unlisted or unknown runner', () => {
    expect(resolveRunCapabilities(metadata({ runner: 'mocha' }))).toEqual(
      DEFAULT_CAPABILITIES
    )
    expect(resolveRunCapabilities(undefined)).toEqual(DEFAULT_CAPABILITIES)
  })
})

describe('configPathOf', () => {
  it('prefers configFilePath over configFile', () => {
    const options = (o: object) => metadata({ options: o })
    expect(
      configPathOf(options({ configFilePath: '/a', configFile: '/b' }))
    ).toBe('/a')
    expect(configPathOf(options({ configFile: '/b' }))).toBe('/b')
    expect(configPathOf(options({}))).toBeUndefined()
    expect(configPathOf(undefined)).toBeUndefined()
  })
})

describe('runPayload', () => {
  it("adds the run's launch settings from its metadata to the entry", () => {
    const md = metadata({
      options: {
        framework: 'mocha',
        configFile: '/wdio.conf.ts',
        rerunCommand: 'npx wdio run',
        launchCommand: 'npx wdio'
      }
    })
    expect(
      runPayload(md, { uid: 'u', entryType: 'test', label: 'a' }, false)
    ).toEqual({
      uid: 'u',
      entryType: 'test',
      label: 'a',
      runAll: false,
      framework: 'mocha',
      configFile: '/wdio.conf.ts',
      rerunCommand: 'npx wdio run',
      launchCommand: 'npx wdio'
    })
  })

  it('names the typed runner over the older option, and leaves out what the metadata lacks', () => {
    const md = metadata({
      runner: 'nightwatch',
      options: { framework: 'stale' }
    })
    expect(runPayload(md, { uid: 'u', entryType: 'suite' }, true)).toEqual({
      uid: 'u',
      entryType: 'suite',
      runAll: true,
      framework: 'nightwatch',
      configFile: undefined,
      rerunCommand: undefined,
      launchCommand: undefined
    })
  })
})
