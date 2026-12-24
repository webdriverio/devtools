import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SaveWatcher, type SavedFile } from '../src/save-watcher.js'

let root: string
let saves: SavedFile[]
let watcher: SaveWatcher

const inRoot = (name: string) => path.join(root, name)
/** Longer than the watcher settles for, so an unwanted save would have arrived. */
const quiet = () => new Promise((resolve) => setTimeout(resolve, 400))

beforeEach(async () => {
  root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), 'save-watcher-'))
  )
  await fs.writeFile(inRoot('login.e2e.ts'), 'before')
  saves = []
  watcher = new SaveWatcher((save) => saves.push(save))
})

afterEach(async () => {
  watcher.stop()
  await fs.rm(root, { recursive: true, force: true })
})

describe('SaveWatcher', () => {
  it('announces one save, under the path the run recorded', async () => {
    watcher.watch(['login.e2e.ts'], root)

    await fs.writeFile(inRoot('login.e2e.ts'), 'after')
    await fs.appendFile(inRoot('login.e2e.ts'), '!')

    await vi.waitFor(() => expect(saves).toHaveLength(1), 2000)
    await quiet()
    expect(saves).toEqual([
      {
        file: 'login.e2e.ts',
        recorded: true,
        before: 'before',
        after: 'after!'
      }
    ])
  })

  it('sees an editor that saves by renaming, more than once', async () => {
    const file = inRoot('login.e2e.ts')
    watcher.watch([`file://${file}`], root)

    for (const count of [1, 2]) {
      await fs.writeFile(inRoot('swap'), `after ${count}`)
      await fs.rename(inRoot('swap'), file)
      await vi.waitFor(() => expect(saves).toHaveLength(count), 2000)
      await quiet()
    }
    expect(saves[1]).toEqual({
      file: `file://${file}`,
      recorded: true,
      before: 'after 1',
      after: 'after 2'
    })
  })

  it('sees a second save in the same tick of the clock', async () => {
    const file = inRoot('login.e2e.ts')
    const tick = new Date('2030-01-01')
    watcher.watch([file], root)

    for (const count of [1, 2]) {
      await fs.writeFile(inRoot('swap'), `after ${count}`)
      await fs.utimes(inRoot('swap'), tick, tick)
      await fs.rename(inRoot('swap'), file)
      await vi.waitFor(() => expect(saves).toHaveLength(count), 2000)
    }
  })

  it('announces a helper beside the spec as not recorded, and no other kind of file', async () => {
    watcher.watch([inRoot('login.e2e.ts')], root)

    await fs.writeFile(inRoot('trace.json'), '{}')
    await fs.writeFile(inRoot('login.page.ts'), 'page')

    await vi.waitFor(() => expect(saves).toHaveLength(1), 2000)
    await quiet()
    expect(saves).toEqual([{ file: inRoot('login.page.ts'), recorded: false }])
  })

  it('still watches the sources after one whose path cannot be read', async () => {
    watcher.watch(
      [
        'file:///a%2Fb.ts',
        'file://server/x.ts',
        `${'x'.repeat(5000)}.ts`,
        'null\0byte.ts',
        'login.e2e.ts'
      ],
      root
    )

    await fs.writeFile(inRoot('login.e2e.ts'), 'after')

    await vi.waitFor(() => expect(saves).toHaveLength(1), 2000)
  })

  it('says nothing of a deleted file, a touched permission or a source that is not on disk', async () => {
    watcher.watch(
      [inRoot('login.e2e.ts'), 'http://localhost/app.js', 'gone/spec.ts'],
      root
    )

    await fs.chmod(inRoot('login.e2e.ts'), 0o600)
    await quiet()
    await fs.rm(inRoot('login.e2e.ts'))
    await quiet()
    expect(saves).toEqual([])
  })
})
