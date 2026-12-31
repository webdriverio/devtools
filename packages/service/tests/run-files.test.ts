import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { planRun } from '../src/run-files.js'

let rootDir: string
beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-files-'))
  for (const [name, tests] of Object.entries({ a: 1, b: 2, 'b.slow': 3 })) {
    fs.writeFileSync(
      path.join(rootDir, `${name}.spec.ts`),
      Array.from({ length: tests }, (_, i) => `it('t${i}', run)`).join('\n')
    )
  }
})
afterEach(() => fs.rmSync(rootDir, { recursive: true, force: true }))

const planned = (
  config: Parameters<typeof planRun>[0],
  caps: unknown = [{}]
): Record<string, number> | undefined => {
  const files = planRun({ rootDir, ...config }, caps)?.files
  return (
    files &&
    Object.fromEntries(
      Object.entries(files).map(([file, tests]) => [path.basename(file), tests])
    )
  )
}

describe('planRun', () => {
  it('counts the tests of every spec file, whatever its pattern', () => {
    const all = { 'a.spec.ts': 1, 'b.spec.ts': 2, 'b.slow.spec.ts': 3 }
    expect(planned({ specs: ['./*.spec.ts'] })).toEqual(all)
    expect(
      planned({ specs: [['./a.spec.ts', './b.spec.ts'], './b.slow.spec.ts'] })
    ).toEqual(all)
  })

  it('leaves out what is excluded, by pattern or by a word', () => {
    const left = { 'a.spec.ts': 1, 'b.spec.ts': 2 }
    const specs = ['./*.spec.ts']
    expect(planned({ specs, exclude: ['./*.slow.spec.ts'] })).toEqual(left)
    expect(planned({ specs, exclude: ['slow'] })).toEqual(left)
    expect(
      planned({ specs }, [{ 'wdio:exclude': ['./b.slow.spec.ts'] }])
    ).toEqual(left)
  })

  it("follows the command line's suites and a capability's own specs", () => {
    const suites = { quick: ['./a.spec.ts'] }
    const specs = ['./*.spec.ts']
    expect(planned({ specs, suites, suite: ['quick'] })).toEqual({
      'a.spec.ts': 1
    })
    expect(
      planned({ specs: [] }, [
        { 'wdio:specs': ['./a.spec.ts'] },
        { 'wdio:specs': ['./b.spec.ts'] }
      ])
    ).toEqual({ 'a.spec.ts': 1, 'b.spec.ts': 2 })
  })

  it('has no plan when a filter leaves tests out, or the run is watched', () => {
    const specs = ['./*.spec.ts']
    for (const filter of [
      { mochaOpts: { grep: 'login' } },
      { mochaOpts: { fgrep: 'login' } },
      { cucumberOpts: { tags: '@smoke' } },
      { shard: { total: 2 } },
      { watch: true },
      { specs: ['./a.spec.ts:12'] }
    ]) {
      expect(planned({ specs, ...filter })).toBeUndefined()
    }
    expect(
      planned({ specs, cucumberOpts: { tags: '', name: [] } })
    ).toBeDefined()
  })
})
