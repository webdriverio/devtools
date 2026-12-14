import { html, nothing } from 'lit'
import {
  replaysInOrder,
  replaysStrictly,
  type PreservedAttempt
} from '@wdio/devtools-shared'
import {
  requestBaselineRerun,
  type BaselineRerunDetail
} from '../../../controller/baseline-api.js'
import {
  ORDERED_REPLAY_TITLE,
  REPLAY_TITLE,
  STRICT_REPLAY_IN_UI,
  STRICT_REPLAY_TITLE
} from './constants.js'
import { describePageOrder } from './page-order.js'
import { rerunVerdict } from './rerun-verdict.js'

/** The label, title and badge class of the rerun the latest run was launched as, for where it cannot be rerun from (the pop-out). */
export function latestKind(latest: { replayed: boolean; strict: boolean }): {
  label: string
  title: string
  replayed: boolean
} {
  if (latest.replayed && latest.strict) {
    return {
      label: 'Replay strict',
      title: `The latest run was launched as a strict replay. ${STRICT_REPLAY_TITLE}`,
      replayed: true
    }
  }
  return latest.replayed
    ? {
        label: 'Replay network',
        title:
          "The latest run was launched to replay the baseline's recorded responses. A browser without WebDriver BiDi, or one that refused the intercept, reaches the live server instead, and the run's log says so",
        replayed: true
      }
    : {
        label: 'Rerun live',
        title: 'The latest run was launched against the live server',
        replayed: false
      }
}

function renderLatestKind(latest: { replayed: boolean; strict: boolean }) {
  const kind = latestKind(latest)
  return html`<span
    class="network-badge ${kind.replayed ? 'replayed' : ''}"
    title="${kind.title}"
    >${kind.label}</span
  >`
}

/** Which rerun a button launches: a replay (strict or not) or a live rerun. */
type RerunKind = Omit<BaselineRerunDetail, 'testUid'>

function rerunButton(
  testUid: string,
  kind: RerunKind,
  active: boolean,
  label: string,
  title: string
) {
  return html`<button
    class="action rerun ${active ? 'active' : ''}"
    aria-pressed="${active}"
    @click="${() => requestBaselineRerun({ testUid, ...kind })}"
    title="${title}"
  >
    ${label}
  </button>`
}

// The buttons show which way the latest run went, and each reruns that way again. Strict needs what the pages looked like.
function renderRerunButtons(
  testUid: string,
  latest: { replayed: boolean; strict: boolean },
  can: { inOrder: boolean; strictly: boolean }
) {
  return html`
    <div
      class="rerun-actions"
      role="group"
      aria-label="Rerun against this baseline"
    >
      ${rerunButton(
        testUid,
        { replay: true },
        latest.replayed && !latest.strict,
        'Replay network',
        can.inOrder ? ORDERED_REPLAY_TITLE : REPLAY_TITLE
      )}
      ${
        STRICT_REPLAY_IN_UI && can.strictly
          ? rerunButton(
              testUid,
              { replay: true, strict: true },
              latest.replayed && latest.strict,
              'Replay strict',
              STRICT_REPLAY_TITLE
            )
          : nothing
      }
      ${rerunButton(
        testUid,
        { replay: false },
        !latest.replayed,
        'Rerun live',
        'Rerun this test against the live server and compare it with this baseline'
      )}
    </div>
  `
}

/**
 * The row under the toolbar for rerunning against this baseline: which rerun
 * the latest run was launched as, highlighted on the rerun that produced it where a run can
 * be launched, so a replay and a live rerun can be read side by side. Its own
 * row keeps the toolbar's pills readable. Under it, what the replayed and live reruns say together.
 */
export function renderRerunBar(
  baseline: PreservedAttempt,
  testUid: string | undefined
) {
  const replayed = baseline.networkReplayed === true
  const strict = replayed && baseline.networkReplayStrict === true
  const inOrder = replaysInOrder(baseline)
  const verdict = rerunVerdict(
    baseline.rerunOutcomes,
    baseline.test.state,
    inOrder,
    baseline.test.error
  )
  const pageOrder = describePageOrder(baseline.orderEvents)
  const whose = baseline.test.state === 'failed' ? "Failed run's" : "Baseline's"
  const order = pageOrder && `${whose} page saw: ${pageOrder}`
  return html`
    <div class="rerun-bar">
      <span class="rerun-label">Latest run</span>
      ${
        testUid
          ? renderRerunButtons(
              testUid,
              { replayed, strict },
              { inOrder, strictly: replaysStrictly(baseline) }
            )
          : renderLatestKind({ replayed, strict })
      }
    </div>
    ${
      verdict || order
        ? html`<div class="rerun-verdict">
            ${verdict ? html`<div>${verdict}</div>` : nothing}
            ${
              order
                ? html`<div
                    class="rerun-order"
                    title="${describePageOrder(baseline.orderEvents, true) ?? ''}"
                  >
                    ${order}
                  </div>`
                : nothing
            }
          </div>`
        : nothing
    }
  `
}
