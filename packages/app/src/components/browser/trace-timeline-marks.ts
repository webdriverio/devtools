import { html, nothing, type TemplateResult } from 'lit'
import {
  failedCommands,
  isKeyboardCommand,
  type CommandLog,
  type TraceActionGroupNode
} from '@wdio/devtools-shared'

import { formatDuration } from '../workbench/actionItems/duration.js'
import { actionText } from '../workbench/actionItems/target.js'
import {
  formatTickLabel,
  formatTimecode,
  tickStep,
  type FilmClip
} from './trace-timeline-utils.js'

/** What the page showed: each picture where the page came to look like it, repeated for as long as it did. */
export function film(
  clips: readonly FilmClip[],
  srcOf: (entry: string) => string | undefined
): TemplateResult {
  return html`<div class="film">
    ${clips.map(({ from, to, frame }) => {
      const src = frame && srcOf(frame.entry)
      return html`<div
        class="thumb"
        ?data-waiting="${frame && !src}"
        style="left:${from * 100}%;width:${(to - from) * 100}%;${
          src ? `background-image:url(${src})` : ''
        }"
      ></div>`
    })}
  </div>`
}

/** Where each test of a trace that holds several begins. */
export const testMarks = (
  tests: readonly TraceActionGroupNode[],
  fraction: (time: number) => number
): TemplateResult[] =>
  tests.map(
    ({ title, startTime }) =>
      html`<div
        class="test-mark"
        title="${title}"
        style="left:${fraction(startTime) * 100}%"
      ></div>`
  )

/** Where an action failed: a quick one is a sliver of the track, seen by nobody. */
export const failMarks = (
  commands: readonly CommandLog[],
  fraction: (time: number) => number
): TemplateResult[] =>
  failedCommands(commands).map(
    ({ timestamp }) =>
      html`<div
        class="fail-mark"
        style="left:${fraction(timestamp) * 100}%"
      ></div>`
  )

/** The seconds under the strip. */
export function ruler(duration: number): TemplateResult {
  const step = tickStep(duration)
  const ticks: number[] = []
  for (let tick = step; tick < duration; tick += step) {
    ticks.push(tick)
  }
  return html`<div class="ruler" aria-hidden="true">
    ${ticks.map(
      (tick) =>
        html`<span style="left:${(tick / duration) * 100}%"
          >${formatTickLabel(tick)}</span
        >`
    )}
  </div>`
}

function barKind(command: CommandLog): string {
  if (command.error) {
    return 'failed'
  }
  if (isKeyboardCommand(command.command)) {
    return 'keyboard'
  }
  return command.point ? 'pointer' : ''
}

/** An action from when it started to when it finished, as shares of the strip, so a slow one reads as long. */
export function actionBar(
  command: CommandLog,
  from: number,
  to: number,
  now: boolean
): TemplateResult {
  return html`<div
    class="action ${barKind(command)} ${now ? 'now' : ''}"
    style="left:${from * 100}%;width:${(to - from) * 100}%;"
  >
    <span>${actionText(command)}</span>
  </div>`
}

/** Under the picture shown while pointing at the strip: when it was, in which test, and what ran then. */
export function previewCaption(
  at: number,
  action?: CommandLog,
  test?: string
): TemplateResult {
  return html`${test ? html`<p class="test">${test}</p>` : nothing}
    <p>
      <b>${formatTimecode(at)}</b>
      ${
        action
          ? html`<span class="${action.error ? 'failed' : ''}"
                >${actionText(action)}</span
              >
              ${formatDuration(
                action.timestamp - (action.startTime ?? action.timestamp)
              )}`
          : nothing
      }
    </p>`
}
