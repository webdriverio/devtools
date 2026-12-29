import { describe, expect, it } from 'vitest'
import type { ReplayReport, RerunOutcome } from '@wdio/devtools-shared'

import { rerunVerdict } from '../src/components/workbench/compare/rerun-verdict.js'

const passed: RerunOutcome = { status: 'passed', finishedAt: 2000 }
const failed: RerunOutcome = { status: 'failed', finishedAt: 3000 }

describe('rerunVerdict', () => {
  it('blames the recorded data when only the replay fails', () => {
    expect(rerunVerdict({ replayed: failed, live: passed }, 'failed')).toBe(
      'Failed when replayed, passed live: the recorded data caused it.'
    )
  })

  it('clears the recorded data when only the live rerun fails', () => {
    expect(rerunVerdict({ replayed: passed, live: failed }, 'failed')).toBe(
      'Passed when replayed, failed live: it was not the recorded data.'
    )
  })

  it('reads a pass both ways as a timing race', () => {
    expect(rerunVerdict({ replayed: passed, live: passed }, 'failed')).toBe(
      'Passed when replayed and live: a timing race.'
    )
  })

  it('reads a failure both ways as a broken test or app', () => {
    expect(rerunVerdict({ replayed: failed, live: failed }, 'failed')).toBe(
      'Failed when replayed and live: the test or app is broken.'
    )
  })

  it('names the different values a live failure received, without calling the test broken', () => {
    const baselineError = {
      message:
        'Expect $(`#user_value`) to have text\n\nExpected: /^.{6,}$/\nReceived: "1223"'
    }
    const liveOnOtherData: RerunOutcome = {
      ...failed,
      message:
        'Expect $(`#user_value`) to have text\n\nExpected: /^.{6,}$/\nReceived: "erik"'
    }
    expect(
      rerunVerdict(
        { replayed: failed, live: liveOnOtherData },
        'failed',
        false,
        baselineError
      )
    ).toBe(
      'Failed when replayed and live, but on different values: live received "erik" where the baseline received "1223". If the server sends different data each run, more live reruns tell a data flake from a broken test or app.'
    )
    // The same value both times is the same failure.
    expect(
      rerunVerdict(
        {
          replayed: failed,
          live: { ...failed, message: baselineError.message }
        },
        'failed',
        false,
        baselineError
      )
    ).toBe('Failed when replayed and live: the test or app is broken.')
  })

  it('names Rerun live when only a replay has finished', () => {
    expect(rerunVerdict({ replayed: failed }, 'failed')).toBe(
      'Failed when replayed. Rerun live to see whether the recorded data caused it.'
    )
    expect(rerunVerdict({ replayed: passed }, 'failed')).toBe(
      'Passed when replayed. Rerun live to see whether the recorded data caused it.'
    )
  })

  it('names Replay network when only a live rerun has finished', () => {
    expect(rerunVerdict({ live: failed }, 'failed')).toBe(
      'Failed live. Replay network to see whether the recorded data caused it.'
    )
    expect(rerunVerdict({ live: passed }, 'failed')).toBe(
      'Passed live. Replay network to see whether the recorded data caused it.'
    )
  })

  it('says nothing before either rerun has finished', () => {
    expect(rerunVerdict(undefined, 'failed')).toBeUndefined()
    expect(rerunVerdict({}, 'failed')).toBeUndefined()
  })

  it('reads nothing for a baseline that did not fail', () => {
    expect(
      rerunVerdict({ replayed: passed, live: passed }, 'passed')
    ).toBeUndefined()
    expect(rerunVerdict({ replayed: failed }, undefined)).toBeUndefined()
  })
})

describe('rerunVerdict after a replay in the recorded order', () => {
  it('names the order beside the data when only the replay fails', () => {
    expect(
      rerunVerdict({ replayed: failed, live: passed }, 'failed', true)
    ).toBe(
      'Failed when replayed in order, passed live: the recorded data, or the order its page saw it in, caused it.'
    )
  })

  it('no longer calls passing both ways a timing race the replay could have held', () => {
    expect(
      rerunVerdict({ replayed: passed, live: passed }, 'failed', true)
    ).toBe(
      'Passed when replayed in order and live: a race the replay does not hold, such as one inside the browser.'
    )
  })

  it('names the order in the rerun still to try', () => {
    expect(rerunVerdict({ replayed: failed }, 'failed', true)).toBe(
      'Failed when replayed. Rerun live to see whether the recorded data or its order caused it.'
    )
  })
})

describe("rerunVerdict after a replay's report", () => {
  const ordered = { released: 4, skipped: [], unreached: [], checked: true }
  const followed = { served: 2, unserved: [], ordered }

  it('leads with the replay following the recording, then reads the reruns', () => {
    expect(
      rerunVerdict(
        { replayed: { ...failed, report: followed }, live: passed },
        'failed',
        true
      )
    ).toBe(
      'Replay followed the recording: 4 recorded events released in order, the page matched at every check. Failed when replayed in order, passed live: the recorded data, or the order its page saw it in, caused it.'
    )
    expect(
      rerunVerdict(
        {
          replayed: {
            ...failed,
            report: {
              served: 1,
              unserved: [],
              ordered: {
                released: 1,
                skipped: [],
                unreached: [],
                checked: false
              }
            }
          }
        },
        'failed',
        true
      )
    ).toBe(
      'Replay followed the recording: 1 recorded event released in order. Failed when replayed. Rerun live to see whether the recorded data or its order caused it.'
    )
  })

  it('counts the responses a replay without a recorded order served, and says it for a passed baseline too', () => {
    expect(
      rerunVerdict(
        { replayed: { ...passed, report: { served: 3, unserved: [] } } },
        'passed'
      )
    ).toBe('Replay followed the recording: 3 recorded responses served.')
  })

  it('names the cookies the recording masked only when the replay failed otherwise than its baseline', () => {
    const report = {
      served: 3,
      unserved: [],
      withoutCookies: ['POST https://a.test/login']
    }
    expect(
      rerunVerdict({ replayed: { ...passed, report } }, 'passed')
    ).not.toContain('cookies')
    expect(
      rerunVerdict({ replayed: { ...failed, report } }, 'passed')
    ).toContain(
      'The cookies 1 response set are masked in the recording, so the browser did not get them (first: POST https://a.test/login).'
    )
    // Also when it left the recording: a call the server refused may have failed for want of them.
    expect(
      rerunVerdict(
        {
          replayed: {
            ...failed,
            report: { ...report, unserved: ['GET https://a.test/me'] }
          }
        },
        'passed'
      )
    ).toMatch(/^Replay left the recording: .* The cookies 1 response set /)
    const cookiesTold = (message: string, baseline: string) =>
      rerunVerdict(
        { replayed: { ...failed, report, message } },
        'failed',
        false,
        { message: baseline }
      )?.includes('cookies')
    const got = (value: string) => `expect(a).toBe(b)\nReceived: "${value}"`
    const waited = (ms: number) => `Timed out (${ms}ms)\n  session ${ms}`
    expect(cookiesTold(got('beta'), got('beta'))).toBe(false)
    expect(cookiesTold(got('beta'), got('gamma'))).toBe(true)
    expect(cookiesTold(waited(5012), waited(5276))).toBe(false)
    expect(cookiesTold(waited(5012), 'no such element')).toBe(true)
  })

  it('still reads a replay that blocked requests the recording does not have as following it, and says what it blocked', () => {
    expect(
      rerunVerdict(
        {
          replayed: {
            ...failed,
            report: {
              ...followed,
              blocked: ['GET http://127.0.0.1:4570/extra']
            }
          },
          live: passed
        },
        'failed',
        true
      )
    ).toBe(
      'Replay followed the recording: 4 recorded events released in order, the page matched at every check. 1 request the recording does not have was blocked (first: GET http://127.0.0.1:4570/extra). Failed when replayed in order, passed live: the recorded data, or the order its page saw it in, caused it.'
    )
    expect(
      rerunVerdict(
        {
          replayed: {
            ...passed,
            report: {
              served: 3,
              unserved: [],
              blocked: ['GET https://a.test/x', 'POST https://a.test/y']
            }
          }
        },
        'passed'
      )
    ).toBe(
      'Replay followed the recording: 3 recorded responses served. 2 requests the recording does not have were blocked (first: GET https://a.test/x).'
    )
  })

  it('says where a replay left the recording in place of a reading, for any baseline', () => {
    const divergence = {
      check: 'dom' as const,
      message: 'The page after answer GET /user differs from the recording'
    }
    const cases: [ReplayReport, string][] = [
      [
        { ...followed, ordered: { ...ordered, divergence } },
        `Replay left the recording: ${divergence.message}. Its pass or fail is not a reading of this baseline.`
      ],
      [
        {
          ...followed,
          ordered: { ...ordered, skipped: ['timer 0', 'answer GET /user'] }
        },
        'Replay left the recording: it could not release 2 recorded events (first: timer 0). Its pass or fail is not a reading of this baseline.'
      ],
      [
        { ...followed, ordered: { ...ordered, unreached: ['getText'] } },
        'Replay left the recording: the test ended before 1 recorded command (first: getText). Its pass or fail is not a reading of this baseline.'
      ],
      [
        { served: 1, unserved: ['GET /user'] },
        'Replay left the recording: 1 call to recorded URLs reached the server (first: GET /user). Its pass or fail is not a reading of this baseline.'
      ],
      [
        {
          served: 0,
          unserved: [],
          notIntercepted: 'the browser session offers no WebDriver BiDi'
        },
        'Replay left the recording: its requests were not intercepted, so they reached the server (the browser session offers no WebDriver BiDi). Its pass or fail is not a reading of this baseline.'
      ]
    ]
    for (const [report, expected] of cases) {
      for (const state of ['failed', 'passed'] as const) {
        expect(
          rerunVerdict(
            { replayed: { ...failed, report }, live: passed },
            state,
            true
          )
        ).toBe(expected)
      }
    }
  })
})
