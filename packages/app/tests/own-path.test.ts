import { describe, expect, it } from 'vitest'

import { ownPaths } from '../src/utils/own-path.js'

describe('ownPaths', () => {
  it('drops the folders every path shares, and a per-test zip name', () => {
    const all = ['/r/out/login/trace.zip', '/r/out/pay/trace.zip']
    expect(all.map(ownPaths(all))).toEqual(['login', 'pay'])
  })

  it('keeps a name of its own', () => {
    const all = ['out/a.zip', 'out/deep/b.zip']
    expect(all.map(ownPaths(all))).toEqual(['a.zip', 'deep/b.zip'])
  })

  it('names a lone trace by its file', () => {
    expect(ownPaths(['/r/out/trace.zip'])('/r/out/trace.zip')).toBe('trace.zip')
  })
})
