import { describe, expect, it } from 'vitest'
import type { Metadata } from '@wdio/devtools-shared'

import { runPayload, specFileOf } from '../src/components/sidebar/run-detail.js'

describe('specFileOf', () => {
  it("keeps the entry's own spec file", () => {
    expect(
      specFileOf({
        uid: 'u',
        entryType: 'test',
        specFile: '/specs/a.e2e.ts',
        callSource: '/specs/b.e2e.ts:3:5'
      })
    ).toBe('/specs/a.e2e.ts')
  })

  it('reads the file from a file URL call site', () => {
    expect(
      specFileOf({
        uid: 'u',
        entryType: 'test',
        callSource: 'file:///specs/a.e2e.ts'
      })
    ).toBe('/specs/a.e2e.ts')
  })

  it('drops the line and column from a path call site', () => {
    expect(
      specFileOf({
        uid: 'u',
        entryType: 'test',
        callSource: '/specs/a.e2e.ts:12:3'
      })
    ).toBe('/specs/a.e2e.ts')
  })

  it('keeps a call site without a position, and has nothing without one', () => {
    expect(
      specFileOf({ uid: 'u', entryType: 'test', callSource: '/specs/a.ts' })
    ).toBe('/specs/a.ts')
    expect(specFileOf({ uid: 'u', entryType: 'test' })).toBeUndefined()
  })
})

describe('runPayload', () => {
  it("adds the run's launch settings from its metadata to the entry", () => {
    const metadata = {
      options: {
        framework: 'mocha',
        configFile: '/wdio.conf.ts',
        rerunCommand: 'npx wdio run',
        launchCommand: 'npx wdio'
      }
    } as unknown as Metadata

    expect(
      runPayload(metadata, { uid: 'u', entryType: 'test', label: 'a' }, false)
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
})
