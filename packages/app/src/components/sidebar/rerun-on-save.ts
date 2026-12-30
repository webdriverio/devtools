import {
  css,
  html,
  type ReactiveController,
  type ReactiveControllerHost,
  type TemplateResult
} from 'lit'
import { TESTS_API, type FileSavedWsPayload } from '@wdio/devtools-shared'

import { notifyApp } from '../../controller/baseline-api.js'
import {
  FILE_SAVED_EVENT,
  RERUN_ON_SAVE_KEY
} from '../../controller/constants.js'
import { notifyRefusal, postToRunner } from '../../controller/runner-api.js'
import { rootSpecFile } from './file-rows.js'
import { findEntry, findRunningUid, runDetailOf } from './run-detail.js'
import type { TestEntry, TestRunDetail, TestRunRequest } from './types.js'

const NOTHING_TO_RERUN =
  'Rerun on save cannot tell which test to run. Rerun one, and each save runs it again.'

const startedNoOther = (file: string, when: string) =>
  `${file.split(/[\\/]/).pop()} was saved ${when}, so it started no other. Save it again to rerun.`

/** Whether two spellings name one file: a runner can report a spec's path relative and its source's absolute. */
function sameFile(a: string | undefined, b: string): boolean {
  if (!a) {
    return false
  }
  const [short, long] = [a, b]
    .map((path) => path.replace(/\\/g, '/').replace(/^file:\/\//, ''))
    .sort((x, y) => x.length - y.length)
  return long === short || long.endsWith(`/${short}`)
}

/** What was launched last: one entry, or several. */
type LastRun = TestRunDetail & Pick<TestRunRequest, 'groups'>

const holds = (entry: TestEntry | undefined, uid: string): boolean =>
  entry !== undefined && findEntry([entry], uid) !== undefined

/** One run of all of these, or undefined for none. */
const together = (
  groups: TestRunDetail[][],
  preserveBaseline: boolean | undefined
): TestRunRequest | undefined =>
  groups.length
    ? {
        ...groups[0][0],
        preserveBaseline,
        ...(groups.flat().length > 1 && { groups })
      }
    : undefined

/**
 * What a save reruns: the last run, unless the save is in another spec file. With neither, the suites of the saved spec,
 * the only one that failed, or the only one there is. Of a last run of several, only those in the saved spec; for any
 * other file those that have not passed yet, or all of them once they have.
 */
export function runForSave(
  file: string,
  roots: readonly TestEntry[],
  last: LastRun | undefined,
  renamed: readonly string[] = []
): TestRunRequest | undefined {
  // Without its names the runner takes the whole file, as nothing answers to the old ones.
  const wholeSuite = (root: TestEntry): TestRunDetail => ({
    ...runDetailOf(root),
    ...(renamed.includes(root.uid) && {
      fullTitle: undefined,
      label: undefined
    })
  })
  // A scenario reruns by its line, which the save may have moved to another one, and a test by its name and its suites'.
  const moved = (root: TestEntry, entry: TestEntry): boolean =>
    (entry.featureLine !== undefined && sameFile(entry.featureFile, file)) ||
    renamed.some((uid) => holds(findEntry([root], uid), entry.uid))
  const saved = roots.filter((root) => sameFile(rootSpecFile(root), file))
  // Without it the backend drops every preserved run, and Compare goes with them.
  const preserveBaseline = last?.preserveBaseline
  const ran = (last?.groups?.flat() ?? (last ? [last] : [])).flatMap((run) => {
    const root = roots.find((candidate) => holds(candidate, run.uid))
    const entry = root && findEntry([root], run.uid)
    return entry && (!saved.length || saved.includes(root))
      ? [{ root, entry }]
      : []
  })
  if (!ran.length) {
    const failed = roots.filter((root) => root.state === 'failed')
    const suites = [saved, failed].find(({ length }) => length) ?? roots
    // One that lost its name runs the whole file, so the others in it with it.
    const whole = saved.find(({ uid }) => renamed.includes(uid))
    return whole || suites.length === 1 || saved.length
      ? together(
          (whole ? [whole] : suites).map((root) => [wholeSuite(root)]),
          preserveBaseline
        )
      : undefined
  }
  if (last?.groups) {
    const unfinished = ran.filter(
      ({ entry }) => entry.state !== 'passed' && entry.state !== 'skipped'
    )
    const again = saved.length || !unfinished.length ? ran : unfinished
    const nameless = again.find(({ root }) => renamed.includes(root.uid))
    const left = nameless
      ? again.filter(({ root }) => root === nameless.root)
      : again
    const whole = new Set(
      left
        .filter(({ root, entry }) => moved(root, entry))
        .map(({ root }) => root)
    )
    const parts = last.groups.map((group) =>
      left
        .filter(
          ({ root, entry }) =>
            !whole.has(root) && group.some(({ uid }) => uid === entry.uid)
        )
        .map(({ entry }) => runDetailOf(entry))
    )
    return together(
      [
        ...[...whole].map((root) => [wholeSuite(root)]),
        ...parts.filter(({ length }) => length)
      ],
      preserveBaseline
    )
  }
  const [{ root, entry }] = ran
  return moved(root, entry)
    ? { ...wholeSuite(root), preserveBaseline }
    : {
        ...runDetailOf(entry),
        preserveBaseline,
        replayFrom: last?.replayFrom,
        liveIfNothingToReplay: Boolean(last?.replayFrom)
      }
}

export const rerunOnSaveStyles = css`
  .save-switch {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 4px;
    border-radius: 4px;
  }
  .save-switch span {
    font-size: 11.5px;
    white-space: nowrap;
  }
  /* The icon stands for the words where the tree is too narrow for them. */
  @container tree-head (width < 330px) {
    .save-switch span {
      position: absolute;
      clip-path: inset(50%);
    }
  }
  .save-switch:hover {
    background: var(--vscode-toolbar-hoverBackground);
  }
  .save-switch i {
    position: relative;
    width: 22px;
    height: 12px;
    border-radius: 6px;
    background: color-mix(
      in srgb,
      var(--vscode-descriptionForeground) 45%,
      transparent
    );
    transition: background 160ms ease-out;
  }
  .save-switch i::after {
    content: '';
    position: absolute;
    top: 2px;
    left: 2px;
    width: 8px;
    height: 8px;
    border-radius: 4px;
    background: var(--vscode-editor-background);
    transition:
      left var(--glide),
      width var(--glide);
  }
  .save-switch:active i::after {
    width: 12px;
  }
  .save-switch[aria-checked='true'] {
    color: var(--accent);
  }
  .save-switch[aria-checked='true'] i {
    background: var(--accent);
  }
  .save-switch[aria-checked='true'] i::after {
    left: 12px;
  }
  .save-switch[aria-checked='true']:active i::after {
    left: 8px;
  }
`

/** A run counts as over once the tree has been quiet this long: the next spec file, or a pytest test, can start a moment after the last ended. */
const QUIET_MS = 1000
/** A file saved this soon after the run it started had ended was most likely written by that run. */
const WRITTEN_BY_RUN_MS = 5000
/** Runs that each write a new file would follow each other for ever without an end to it. */
const MAX_WAITED_FILES = 5

/** WebdriverIO suites carry no state while they run, so between two tests only the missing end says the run goes on. */
function isRunning(roots: readonly TestEntry[]): boolean {
  return (
    findRunningUid(roots) !== undefined ||
    roots.some(({ start, end }) => start !== undefined && end === undefined)
  )
}

interface RerunOnSaveOptions {
  entries: () => TestEntry[]
  /** Settles once the run has started or was refused; false when a stop or another run came first. */
  launch: (request: TestRunRequest) => Promise<boolean>
}

/** The explorer's Rerun on save: its setting, and the run each save of a source file starts. */
export class RerunOnSave implements ReactiveController {
  enabled = localStorage.getItem(RERUN_ON_SAVE_KEY) === 'true'
  #host: ReactiveControllerHost
  #options: RerunOnSaveOptions
  #last?: LastRun
  /** Saves waiting for the run in progress to end, oldest first: each spec file's, and the last of any other file. */
  #held: FileSavedWsPayload[] = []
  /** The files saved during a run, up to a save that found none going on: seen again, a file is most likely written by each run. */
  #waited = new Set<string>()
  /** Old names stay in the tree after the rerun that found the new ones, so a uid put here stays. */
  #renamed = new Set<string>()
  #quiet?: ReturnType<typeof setTimeout>
  /** Whether a held save's run still waits to start: the backend lets only one of those that wait go. */
  #starting = false
  /** Whether Stop was pressed here since that run was asked for: what is held now was saved after it. */
  #stopped = false
  /** The file the run did not record whose save started it. */
  #startedBy?: string
  #wasRunning = false
  #endedAt = 0

  constructor(host: ReactiveControllerHost, options: RerunOnSaveOptions) {
    this.#host = host
    this.#options = options
    host.addController(this)
  }

  hostConnected(): void {
    window.addEventListener(FILE_SAVED_EVENT, this.#onSaved)
    if (this.enabled) {
      void this.#askForSaves()
    }
  }

  hostDisconnected(): void {
    window.removeEventListener(FILE_SAVED_EVENT, this.#onSaved)
    this.#dropHeld()
  }

  toggle(): void {
    this.enabled = !this.enabled
    localStorage.setItem(RERUN_ON_SAVE_KEY, String(this.enabled))
    if (this.enabled) {
      void this.#askForSaves()
    } else {
      this.#dropHeld()
    }
    this.#host.requestUpdate()
  }

  renderToggle(): TemplateResult {
    const { enabled } = this
    return html`<button
      class="save-switch"
      role="switch"
      aria-checked="${enabled}"
      title="${
        enabled
          ? 'Rerun on save is on: saving a source file runs the last rerun again'
          : 'Rerun on save is off: turn it on to run the last rerun again with every save'
      }"
      @click="${() => this.toggle()}"
    >
      <icon-mdi-file-refresh-outline
        aria-hidden="true"
      ></icon-mdi-file-refresh-outline>
      <span>Rerun on save</span>
      <i></i>
    </button>`
  }

  /** What a save runs again; nothing after Run all, whose repeat on every save nobody asked for. The part of a run of several that a save repeats does not take its place. */
  launched(detail: LastRun | undefined, bySave: boolean): void {
    if (!bySave || !this.#last?.groups) {
      this.#last = detail
    }
  }

  /** A stop is meant for the runs that wait, too. */
  stopped(): void {
    this.#stopped = true
    this.#dropHeld()
  }

  #dropHeld(): void {
    clearTimeout(this.#quiet)
    this.#quiet = undefined
    this.#held = []
  }

  async #askForSaves(): Promise<void> {
    const refusal = await postToRunner(TESTS_API.watch, {})
    if (refusal) {
      notifyRefusal(refusal)
    }
  }

  hostUpdated(): void {
    const running = isRunning(this.#options.entries())
    if (this.#wasRunning && !running) {
      this.#endedAt = Date.now()
    }
    this.#wasRunning = running
    if (running) {
      clearTimeout(this.#quiet)
      this.#quiet = undefined
    } else if (this.#held.length && !this.#starting) {
      this.#quiet ??= setTimeout(() => void this.#runHeld(), QUIET_MS)
    }
  }

  async #runHeld(): Promise<void> {
    const [next, ...rest] = this.#held
    this.#dropHeld()
    if (next) {
      this.#held = rest
      this.#starting = true
      this.#stopped = false
      if (!(await this.#rerun(next, true)) && !this.#stopped) {
        this.#dropHeld()
      }
      this.#starting = false
      // One that started no run brings no update for the next to wait on.
      this.#host.requestUpdate()
    }
  }

  #onSaved = (event: CustomEvent<FileSavedWsPayload>): void => {
    event.detail.renamed?.forEach((uid) => this.#renamed.add(uid))
    if (!this.enabled) {
      return
    }
    const saved = event.detail
    const { file, recorded } = saved
    // The first run is left to finish. A file the run did not record may be one the run itself writes beside its
    // sources, so it waits too, and starts no other run when the next one saves it again.
    // Behind a waiting one it waits as well: the backend skips a save older than the last it ran.
    if (
      this.#held.length ||
      this.#starting ||
      ((!this.#last || !recorded) && isRunning(this.#options.entries()))
    ) {
      this.#hold(saved)
      return
    }
    if (
      this.#startedBy === file &&
      Date.now() - this.#endedAt < WRITTEN_BY_RUN_MS
    ) {
      this.#startedBy = undefined
      notifyApp(startedNoOther(file, 'as the run it started ended'))
      return
    }
    this.#waited.clear()
    void this.#rerun(saved)
    this.#startedBy = recorded ? undefined : file
  }

  #hold(saved: FileSavedWsPayload): void {
    const { file } = saved
    const roots = this.#options.entries()
    const isSpec = (path: string) =>
      roots.some((root) => sameFile(rootSpecFile(root), path))
    const isNew =
      saved.recorded ||
      (!this.#waited.has(file) && this.#waited.size < MAX_WAITED_FILES)
    if (isNew || this.#held.some((held) => held.file === file)) {
      this.#held = [
        ...this.#held.filter(
          (held) => held.file !== file && (isSpec(held.file) || isSpec(file))
        ),
        saved
      ]
    } else if (!this.#held.length) {
      notifyApp(startedNoOther(file, 'during the run another save had started'))
    }
    this.#waited.add(file)
  }

  async #rerun(
    { file, save }: FileSavedWsPayload,
    afterRun?: true
  ): Promise<boolean> {
    const request = runForSave(file, this.#options.entries(), this.#last, [
      ...this.#renamed
    ])
    if (request) {
      return this.#options.launch({ ...request, save, afterRun })
    }
    notifyApp(NOTHING_TO_RERUN)
    return true
  }
}
