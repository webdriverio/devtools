import { describe, expect, it } from 'vitest'
import { resolveServiceOutputDir } from '../src/output-dir.js'

describe('resolveServiceOutputDir', () => {
  it('uses outputDir over rootDir', () => {
    expect(
      resolveServiceOutputDir({ outputDir: '/out', rootDir: '/root' })
    ).toBe('/out/test-results')
  })

  it('falls back to rootDir when outputDir is unset', () => {
    expect(resolveServiceOutputDir({ rootDir: '/root' })).toBe(
      '/root/test-results'
    )
  })

  it('falls back to rootDir when outputDir is an empty string', () => {
    expect(resolveServiceOutputDir({ outputDir: '', rootDir: '/root' })).toBe(
      '/root/test-results'
    )
  })
})
