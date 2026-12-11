import { html, nothing } from 'lit'
import { replaysInOrder, type PreservedAttempt } from '@wdio/devtools-shared'
import { requestBaselineRerun } from '../../../controller/baseline-api.js'
import { ORDERED_REPLAY_TITLE, REPLAY_TITLE } from './constants.js'
import { describePageOrder } from './page-order.js'
import { rerunVerdict } from './rerun-verdict.js'

/** Which rerun the latest run was launched as, where it cannot be rerun from (the pop-out). */
function renderLatestKind(replayed: boolean) {
  return replayed
    ? html`<span
        class="network-badge replayed"
        title="The latest run was launched to replay the baseline's recorded responses. A browser without WebDriver BiDi, or one that refused the intercept, reaches the live server instead, and the run's log says so"
        >Replay network</span
      >`
    : html`<span
        class="network-badge"
        title="The latest run was launched against the live server"
        >Rerun live</span
      >`
}

function rerunButton(
  testUid: string,
  replay: boolean,
  active: boolean,
  label: string,
  title: string
) {
  return html`<button
    class="action rerun ${active ? 'active' : ''}"
    aria-pressed="${active}"
    @click="${() => requestBaselineRerun({ testUid, replay })}"
    title="${title}"
  >
    ${label}
  </button>`
}

// The pair shows which way the latest run went, and each reruns that way again.
function renderRerunButtons(
  testUid: string,
  replayed: boolean,
  inOrder: boolean
) {
  return html`
    <div
      class="rerun-actions"
      role="group"
      aria-label="Rerun against this baseline"
    >
      ${rerunButton(
        testUid,
        true,
        replayed,
        'Replay network',
        inOrder ? ORDERED_REPLAY_TITLE : REPLAY_TITLE
      )}
      ${rerunButton(
        testUid,
        false,
        !replayed,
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
          ? renderRerunButtons(testUid, replayed, inOrder)
          : renderLatestKind(replayed)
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
