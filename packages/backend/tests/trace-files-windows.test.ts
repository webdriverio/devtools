import type path from 'node:path'
import { expect, it, vi } from 'vitest'

vi.mock('node:path', async (original) => ({
  default: (await original<typeof path>()).win32
}))

import { reportFiles } from '../src/trace-files.js'

const named = (...files: string[]) => reportFiles(files).map((f) => f.path)

it('names no folder of this machine in a report, also for traces on two drives', () => {
  expect(named('C:\\ann\\a\\t.zip', 'C:\\ann\\b\\t.zip')).toEqual([
    'a/t.zip',
    'b/t.zip'
  ])
  expect(named('C:\\ann\\run\\t.zip', 'D:\\ann\\logs\\t.zip')).toEqual([
    't.zip',
    '2/t.zip'
  ])
})
