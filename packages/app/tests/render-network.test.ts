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

  it('names the request an answer swapped places with in its marker title', () => {
    const host = document.createElement('div')
    render(
      renderNetworkSection({
        comparisons: [
          {
            key: 'GET /settings',
            occurrence: 0,
            baseline: { request: request(), finishedBefore: 0 },
            latest: { request: request(), finishedBefore: 0 },
            differences: ['answerOrder'],
            answerOrder: {
              examples: [{ other: 'GET /user', firstInBaseline: true }],
              total: 1
            },
            thirdParty: false,
            carriesFailureValue: false
          }
        ],
        columns: ['baseline', 'latest'],
        commands: { baseline: [], latest: [] },
        onSelectCommand: () => {},
        differencesOnly: false,
        expanded: new Set(),
        onToggleBodies: () => {}
      }),
      host
    )
    const marker = [...host.querySelectorAll('.marker.command')].find(
      (el) => el.textContent?.trim() === 'answer order'
    )
    expect(marker?.getAttribute('title')).toBe(
      'Answered before GET /user in the baseline, after it in the latest run'
    )
  })

  it("shows each run's answer rank in its own column, also swapped", () => {
    const ranks = (
      columns: ['baseline', 'latest'] | ['latest', 'baseline']
    ) => {
      const host = document.createElement('div')
      render(
        renderNetworkSection({
          comparisons: [
            {
              key: 'GET /settings',
              occurrence: 0,
              baseline: { request: request(), finishedBefore: 0 },
              latest: { request: request(), finishedBefore: 0 },
              differences: ['answerOrder'],
              answerOrder: {
                examples: [{ other: 'GET /user', firstInBaseline: true }],
                total: 1
              },
              answerRank: { baseline: 1, latest: 2 },
              thirdParty: false,
              carriesFailureValue: false
            }
          ],
          columns,
          commands: { baseline: [], latest: [] },
          onSelectCommand: () => {},
          differencesOnly: false,
          expanded: new Set(),
          onToggleBodies: () => {}
        }),
        host
      )
      return [...host.querySelectorAll('.net-cell')].map((cell) =>
        cell.querySelector('.net-answer-rank')?.textContent?.trim()
      )
    }
    expect(ranks(['baseline', 'latest'])).toEqual([
      'answered 1st',
      'answered 2nd'
    ])
    expect(ranks(['latest', 'baseline'])).toEqual([
      'answered 2nd',
      'answered 1st'
    ])
  })

  it('shows the ranks of a row whose answer order did not change, without the moved colour', () => {
    const shown = cells({
      key: 'GET /settings',
      occurrence: 0,
      baseline: { request: request(), finishedBefore: 0 },
      latest: { request: request(), finishedBefore: 0 },
      differences: [],
      answerRank: { baseline: 1, latest: 1 },
      thirdParty: false,
      carriesFailureValue: false
    }).map((cell) => cell.querySelector('.net-answer-rank'))
    expect(shown.map((rank) => rank?.textContent?.trim())).toEqual([
      'answered 1st',
      'answered 1st'
    ])
    expect(shown.some((rank) => rank?.classList.contains('moved'))).toBe(false)
  })

  it('colours the ranks of a row whose answer order changed', () => {
    const shown = cells({
      key: 'GET /settings',
      occurrence: 0,
      baseline: { request: request(), finishedBefore: 0 },
      latest: { request: request(), finishedBefore: 0 },
      differences: ['answerOrder'],
      answerOrder: {
        examples: [{ other: 'GET /user', firstInBaseline: true }],
        total: 1
      },
      answerRank: { baseline: 1, latest: 2 },
      thirdParty: false,
      carriesFailureValue: false
    }).map((cell) => cell.querySelector('.net-answer-rank'))
    expect(shown.every((rank) => rank?.classList.contains('moved'))).toBe(true)
  })

  it('shows no answer rank on a row without one', () => {
    expect(
      cells({
        key: 'GET /',
        occurrence: 0,
        baseline: { request: request(), finishedBefore: 0 },
        latest: { request: request(), finishedBefore: 0 },
        differences: [],
        thirdParty: false,
        carriesFailureValue: false
      }).some((cell) => cell.querySelector('.net-answer-rank'))
    ).toBe(false)
  })
})
