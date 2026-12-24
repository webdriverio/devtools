// The wdio-trace-summary bin's exit code when the command itself crashes.

import { afterEach, expect, it, vi } from 'vitest'

vi.mock('../src/trace-summary-cli.js', () => ({
  runTraceSummary: () => Promise.reject(new Error('disk gone'))
}))

afterEach(() => {
  process.exitCode = undefined
})

it('exits 1 when the summary cannot finish', async () => {
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  await import('../src/trace-summary-bin.js')
  await vi.waitFor(() => expect(process.exitCode).toBe(1))
  expect(String(stderr.mock.calls[0]?.[0])).toContain('disk gone')
  stderr.mockRestore()
})
