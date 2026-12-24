import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveSpecFilePath } from '../src/helpers/specFileResolver.js'

// The stack here is this test's own, which would be taken for the spec.
vi.mock('../src/helpers/utils.js', () => ({
  findTestFileFromStack: () => undefined
}))

const argv = process.argv
afterEach(() => {
  process.argv = argv
  vi.restoreAllMocks()
})

/** Empty files under a new folder, which becomes the working directory. */
function project(...files: string[]): string {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'nightwatch-spec-'))
  )
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), '')
  }
  vi.spyOn(process, 'cwd').mockReturnValue(root)
  return root
}

const resolved = (module: string, srcFolders: string[], ...args: string[]) => {
  process.argv = ['node', 'nightwatch', ...args]
  const file = resolveSpecFilePath(
    module.split('/').pop()!,
    module,
    srcFolders,
    undefined
  )
  return file && path.relative(process.cwd(), file)
}

describe('resolveSpecFilePath', () => {
  it('finds a spec named on the command line outside src_folders', () => {
    project('elsewhere/checkout-flow.js')
    const spec = 'elsewhere/checkout-flow.js'
    expect(resolved('checkout-flow', ['bdd'], spec)).toBe(spec)
    expect(resolved('other', ['bdd'], spec)).toBeNull()
  })

  it('takes the spec that was named over another of the same name', () => {
    project('elsewhere/pay.js', 'specs/pay.js', 'specs/e2e/pay.js')
    expect(resolved('pay', ['specs/e2e'], 'elsewhere/pay.js')).toBe(
      'elsewhere/pay.js'
    )
  })

  it('finds each spec that src_folders names as a file', () => {
    project('test/e2e/login.js', 'test/e2e/cart.js', 'test/smoke/login.js')
    expect(resolved('login', ['test/e2e/login.js'])).toBe('test/e2e/login.js')

    const several = [
      'test/e2e/login.js',
      'test/e2e/cart.js',
      'test/smoke/login.js'
    ]
    expect(resolved('e2e/cart', several)).toBe('test/e2e/cart.js')
    expect(resolved('smoke/login', several)).toBe('test/smoke/login.js')
  })

  it('finds a spec whose module name starts with its own source folder', () => {
    project('test/e2e/login.js', 'test/smoke/login.js')
    const folders = ['test/e2e', 'test/smoke']
    expect(resolved('e2e/login', folders)).toBe('test/e2e/login.js')
    expect(resolved('smoke/login', folders)).toBe('test/smoke/login.js')
  })

  it('never answers with a folder, or a spec beside the source folder', () => {
    project('specs/e2e/ship/first.js', 'specs/pay.js')
    expect(resolved('ship', ['specs/e2e'])).toBeNull()
    expect(resolved('pay', ['specs/e2e'])).toBeNull()
  })
})
