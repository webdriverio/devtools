import { describe, expect, it } from 'vitest'

import { specFileOf } from '../src/components/sidebar/run-detail.js'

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
