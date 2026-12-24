import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TraceArtifact } from '@wdio/devtools-shared'
import { announceTraces, say } from '../src/terminal-lines.js'

const artifact = (over: Partial<TraceArtifact>): TraceArtifact => ({
  kind: 'trace',
  path: '/out/a.zip',
  scope: 'session',
  testUids: [],
  retained: true,
  ...over
})

describe('terminal lines', () => {
  const written = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  afterEach(() => written.mockClear())

  it('prints each kept trace once and nothing else', () => {
    const kept = artifact({})
    const all = [
      kept,
      artifact({ kind: 'video' }),
      artifact({ retained: false, path: '' })
    ]
    announceTraces(all)
    all.push(artifact({ path: '/out/b.zip' }))
    announceTraces(all)
    expect(written.mock.calls).toEqual([
      ['DevTools trace saved to /out/a.zip\n'],
      ['DevTools trace saved to /out/b.zip\n']
    ])
  })

  it('marks its own lines', () => {
    say('Dashboard closed.')
    expect(written).toHaveBeenCalledWith('[devtools] Dashboard closed.\n')
  })
})
