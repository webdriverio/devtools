import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

const MODULE = pathToFileURL(
  path.resolve(__dirname, '../src/exit-code.ts')
).href

/** Stands in for WebdriverIO's launcher: any interrupt exits 1. */
function interrupted(body: string): number | null {
  return spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '-e',
      `const { keepExitCodeOnInterrupt } = await import(${JSON.stringify(MODULE)})
       process.on('SIGINT', () => process.exit(1))
       ${body}
       process.emit('SIGINT')`
    ],
    { cwd: path.resolve(__dirname, '..') }
  ).status
}

describe('keepExitCodeOnInterrupt', () => {
  it('ends a waiting run with the code its tests gave', () => {
    expect(interrupted('keepExitCodeOnInterrupt(0)')).toBe(0)
    expect(interrupted('keepExitCodeOnInterrupt(3)')).toBe(3)
  })

  it('leaves the interrupt alone once the wait is over', () => {
    expect(interrupted('keepExitCodeOnInterrupt(0)()')).toBe(1)
  })
})
