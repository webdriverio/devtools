import { describe, it, expect } from 'vitest'

import { BASELINE_API, baselineResponsesPath } from '../src/baseline.js'

describe('baselineResponsesPath', () => {
  it('fills the route with the uid, encoded as one path segment', () => {
    expect(BASELINE_API.responses).toBe('/api/baseline/:testUid/responses')
    expect(baselineResponsesPath('spec.py::Test::test a/b')).toBe(
      '/api/baseline/spec.py%3A%3ATest%3A%3Atest%20a%2Fb/responses'
    )
  })
})
