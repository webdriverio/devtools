// @vitest-environment happy-dom
//
// `renderNetworkSection` returns a Lit template, so it is rendered into a
// detached host and read back from the DOM.

import { describe, it, expect } from 'vitest'
import { render } from 'lit'
import type { NetworkRequest } from '@wdio/devtools-shared'

import { renderNetworkSection } from '../src/components/workbench/compare/render-network.js'
import {
  REPLAYED_REQUEST_LABEL,
  REPLAYED_REQUEST_TITLE
} from '../src/components/workbench/compare/constants.js'
import type { NetworkComparison } from '../src/components/workbench/compare/types.js'

function request(partial: Partial<NetworkRequest> = {}): NetworkRequest {
  return {
    id: 'r1',
    url: 'https://randomuser.me/api/',
    method: 'GET',
    timestamp: 0,
    startTime: 0,
    endTime: 10,
    status: 200,
    type: 'xhr',
    ...partial
  }
}

function cells(comparison: NetworkComparison): Element[] {
  const host = document.createElement('div')
  render(
    renderNetworkSection({
      comparisons: [comparison],
      columns: ['baseline', 'latest'],
      commands: { baseline: [], latest: [] },
      onSelectCommand: () => {},
      differencesOnly: false,
      expanded: new Set(),
      onToggleBodies: () => {}
    }),
    host
  )
  return [...host.querySelectorAll('.net-cell')]
}

describe('renderNetworkSection', () => {
  it('marks the cell of a request answered from the recording, with a title saying why', () => {
    const [baseline, latest] = cells({
      key: 'GET /api/',
      occurrence: 0,
      baseline: { request: request(), finishedBefore: 0 },
      latest: {
        request: request({ replayed: true }),
        finishedBefore: 0
      },
      differences: [],
      thirdParty: false,
      carriesFailureValue: false
    })
    expect(baseline.querySelector('.marker.replayed')).toBeNull()
    const marker = latest.querySelector('.marker.replayed')
    expect(marker?.textContent?.trim()).toBe(REPLAYED_REQUEST_LABEL)
    expect(marker?.getAttribute('title')).toBe(REPLAYED_REQUEST_TITLE)
    expect(REPLAYED_REQUEST_LABEL).toBe('replayed')
  })

  it('marks no cell of a request that reached the server in both runs', () => {
    const rendered = cells({
      key: 'GET /',
      occurrence: 0,
      baseline: { request: request({ type: 'document' }), finishedBefore: 0 },
      latest: { request: request({ type: 'document' }), finishedBefore: 0 },
      differences: ['body'],
      thirdParty: false,
      carriesFailureValue: false
    })
    expect(rendered).toHaveLength(2)
    expect(rendered.some((cell) => cell.querySelector('.replayed'))).toBe(false)
  })
})
