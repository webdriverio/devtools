import {
  compareOrderPlace,
  isInputDispatchingCommand,
  ORDER_REPLAY_SETTLE_MS,
  orderReplayPreload,
  sameOrderEffect,
  type OrderEvent,
  type OrderReplayResult,
  type OrderReplayStep,
  type OrderedCommand,
  type PageSeq,
  type ReplayDivergence,
  type OrderedReplayReport,
  type ReplayOrder,
  checksPages
} from '@wdio/devtools-shared'

import {
  BIDI_SETUP_TIMEOUT_MS,
  type CaptureCallLog
} from './capture-call-guard.js'
import { errorMessage } from './error.js'
import { replayRequestKey, withoutFragment } from './replay-request-key.js'
import { withTimeout } from './with-timeout.js'

/** The page calls an ordered replay makes, through whichever client the framework drives. */
export interface OrderPage {
  /** Runs one step in the page (`ORDER_REPLAY_EXPRESSION`); undefined when the page gave no valid answer. */
  step(step: OrderReplayStep): Promise<OrderReplayResult | undefined>
  /** Registers a document-start script ahead of the collector's; resolves to its id. */
  addPreloadScript(functionDeclaration: string): Promise<string>
  removePreloadScript(id: string): Promise<unknown>
}

/** A request held at the intercept, and how to let it go. */
export interface HeldRequest {
  method: string
  /** The recorded call's URL it stands for. */
  url: string
  /** The URL the page asked for, when it differs (the replay matched it to the recorded call by its path). */
  requested?: string
  /** Answers it from the recording (or lets it through when the recording has no answer for it); settles once sent. */
  answer(): Promise<void>
  /** Fails it, as the recorded run's request failed. */
  fail(): Promise<void>
}

/** How long a replay waits for the page to make a request it is about to answer, or to reach a new document. */
const REQUEST_WITHIN_MS = 1000
const POLL_MS = 5
/** How long a page is given to show an input an earlier action sequence may have caused: a real one is already there
 *  when the sequence returns, and a pointer move or pause caused none, so the wait is kept short. */
const INPUT_SEEN_WITHIN_MS = 250
const DOC_POLL_MS = 50
const RELEASED = 'released'
const LEFT = 'its page was left'

const isAnswer = (event: OrderEvent) =>
  event.kind === 'answer' || event.kind === 'answer-failed'
/** Whether a recorded row is this command. An assertion row is recorded as `expect.<matcher>` or, when the matcher
 *  was called through `.not`, as `expect.not.<matcher>`; the assertion hook starts before the matcher knows which. */
const recordedCommandMatches = (recorded: string, command: string): boolean =>
  recorded === command ||
  (command.startsWith('expect.') &&
    recorded === `expect.not.${command.slice('expect.'.length)}`)
/** How many recorded commands ahead a replayed command is looked for, past rows the run folded or did not place. */
const COMMAND_LOOKAHEAD = 5

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms))

const describeEvent = (event: OrderEvent) =>
  event.kind === 'answer' || event.kind === 'answer-failed'
    ? `${event.kind} ${event.method} ${event.url}`
    : event.kind === 'input'
      ? `input ${event.input ?? ''} on ${event.target ?? 'the page'}`
      : `${event.kind} ${event.made ?? '?'}`

/** Where in the recording a difference was found: after the last event released in that page, or as it loaded. */
const afterWhat = (last: string | undefined) =>
  last ? `after ${last}` : 'as it loaded'

const didWhat = (effect: string | undefined) =>
  effect ? `did "${effect}"` : 'did nothing more'

/**
 * Replays a recorded run in its recorded order. Each fetch or XHR the recording answered is held at the
 * intercept; before each test command, every event the page saw before that command in the recording is released
 * one at a time (an answer given, a timer or frame fired, an input awaited), each once the page has settled after the
 * last. What the replay cannot follow (a request the page never makes, a timer it never sets) is skipped and noted.
 *
 * When the recording says what its pages looked like, it also checks each step against it: what the page looked like
 * before each released event and each command (`OrderEvent.dom`, `PageSeq.dom`), what it did between events
 * (`OrderEvent.effects`), and that every recorded event happened. The first difference is kept for the test's report
 * (`takeReport`) and checking stops; the rest of the run replays as before, so the test still ends.
 */
export class OrderedReplay {
  readonly #events: OrderEvent[]
  readonly #commands: OrderedCommand[]
  readonly #answered: ReadonlySet<string>
  readonly #log: CaptureCallLog
  #page: OrderPage | undefined
  #next = 0
  #commandAt = 0
  /** Where the running command's recorded window ends: the next recorded command's place. */
  #windowEnd: PageSeq | undefined
  /** Where the running command returned in the recording, when it waited on the page (`OrderedCommand.until`): what it
   *  is given while it waits ends there; the window, for what no row places (action sequences), still runs to the next
   *  command. */
  #waitEnd: PageSeq | undefined
  /** Whether the running command's recording noted where it returned (`OrderedCommand.until`). */
  #recordedReturn = false
  #held = new Map<string, HeldRequest[]>()
  #queue: Promise<void> = Promise.resolve()
  #released = 0
  #skipped: string[] = []
  #preloads: { page: OrderPage; id: string }[] = []
  /** Each recorded document's stand-in in the replay, and the replay's documents already standing for one. */
  #docs = new Map<number, number>()
  #pageDocs = new Set<number>()
  /** Calls of each recorded document's request already released, by `doc key`: which held request a call is. */
  #takenCalls = new Map<string, Set<number>>()
  #passThrough = false
  /** Sequences no row places (Selenium's actions) sent since the last input the replay released; each may have caused
   *  one, or none (a move or a pause), which only the page can tell. */
  #unplacedSequences = 0
  /** Whether this replay checks its steps: the recording carries what its pages looked like. */
  readonly #checks: boolean
  #divergence: ReplayDivergence | undefined
  /** What the running test released, skipped and checked, for its report (`takeReport`). */
  #testReleased = 0
  #testSkipped: string[] = []
  #testChecked = false
  #testDivergence: ReplayDivergence | undefined
  /** Whether the running test matched a recorded command, which tells whose recorded commands it is running. */
  #testMatched = false
  /** The last event released in each of the replay's documents, to say where a difference was found. */
  #lastReleased = new Map<number, string>()

  constructor(order: ReplayOrder, log: CaptureCallLog) {
    this.#events = [...order.events].sort(compareOrderPlace)
    this.#commands = order.commands
    this.#log = log
    this.#checks = this.#recordsFootprints(order, log)
    this.#answered = new Set(
      this.#events
        .filter(isAnswer)
        .map((e) => replayRequestKey(e.method ?? 'GET', e.url ?? ''))
    )
  }

  /** Where the replay first left its recording; undefined while it has not, or when the recording cannot be checked. */
  get divergence(): ReplayDivergence | undefined {
    return this.#divergence
  }

  /** What the replay did since the last report: the running test's part of it, for the dashboard. */
  takeReport(): OrderedReplayReport {
    const unreached = this.#takeUnreached()
    const report: OrderedReplayReport = {
      released: this.#testReleased,
      skipped: this.#testSkipped,
      unreached,
      checked: this.#testChecked,
      ...(this.#testDivergence ? { divergence: this.#testDivergence } : {})
    }
    this.#testReleased = 0
    this.#testSkipped = []
    this.#testChecked = false
    this.#testDivergence = undefined
    return report
  }

  /**
   * The ending test's recorded commands it never reached, so what the recording's page saw around them never happened;
   * the replay then moves past them. Only the test's own: a preserved suite's later tests keep theirs. Whose they are
   * is told by the last command the test matched, so a test that matched none, or a recording that names no test for
   * its commands, counts none.
   */
  #takeUnreached(): string[] {
    const matched = this.#testMatched
    this.#testMatched = false
    const test = matched ? this.#commands[this.#commandAt - 1]?.test : undefined
    if (test === undefined) {
      return []
    }
    const unreached: string[] = []
    while (this.#commands[this.#commandAt]?.test === test) {
      unreached.push(this.#commands[this.#commandAt].command)
      this.#commandAt++
    }
    return unreached
  }

  /** Whether a page of this replay was switched to replay mode. */
  get armed(): boolean {
    return this.#preloads.length > 0
  }

  /** Switches the session's future documents to replay mode, ahead of the collector's own preload. */
  async armPage(page: OrderPage): Promise<boolean> {
    try {
      const id = await page.addPreloadScript(orderReplayPreload())
      // Only a page that took the preload replays: one that refused it must not take an armed session's place.
      this.#page = page
      this.#preloads.push({ page, id })
      return true
    } catch (err) {
      this.#log(
        'warn',
        `ordered replay: could not prepare the page (${errorMessage(err)}); responses are replayed without their order`
      )
      return false
    }
  }

  /** Whether a held request is one the recording answered in its order, so it waits for its turn. */
  claims(method: string, url: string): boolean {
    return this.#answered.has(replayRequestKey(method, url))
  }

  /** The URLs whose answers or failures the recording ordered, for the intercept. */
  urls(): string[] {
    return [
      ...new Set(
        this.#events
          .filter(isAnswer)
          .map((event) => withoutFragment(event.url ?? ''))
      )
    ]
  }

  /** While a test script runs in the page (`execute`, `executeAsync`): its requests are answered at once (`hold`). */
  passThrough(on: boolean): void {
    this.#passThrough = on
  }

  /** Each request the page asked for by another URL than the recorded call it stands for (`requested recorded`, as
   *  `replayRequestKey`s), so the page checks take one for the other. */
  #standsFor = new Set<string>()

  /** Holds a request for its turn. While a test script runs in the page it may wait on its own request, and no command
   *  comes to release it until it ends: it is answered at once, and keeps its place so later calls still match. */
  hold(request: HeldRequest): void {
    const key = replayRequestKey(request.method, request.url)
    if (request.requested !== undefined) {
      this.#standsFor.add(
        `${replayRequestKey(request.method, request.requested)} ${key}`
      )
    }
    const queue = this.#held.get(key) ?? []
    if (this.#passThrough) {
      void request.answer()
      const done = async () => {}
      queue.push({ ...request, answer: done, fail: done })
    } else {
      queue.push(request)
    }
    this.#held.set(key, queue)
  }

  /** Before a top-level command: releases what the recording's page saw before this command started. */
  beforeCommand(
    command: string,
    /** Called once the command's own place is reached, before what an input command's own input follows. */
    onPlaced?: () => Promise<void>
  ): Promise<void> {
    const at = this.#commands
      .slice(this.#commandAt, this.#commandAt + COMMAND_LOOKAHEAD)
      .findIndex((recorded) =>
        recordedCommandMatches(recorded.command, command)
      )
    if (at < 0) {
      this.#windowEnd = undefined
      this.#waitEnd = undefined
      this.#recordedReturn = false
      return Promise.resolve()
    }
    const index = this.#commandAt + at
    this.#commandAt = index + 1
    this.#testMatched = true
    const { pageSeq: place, until } = this.#commands[index]
    const next = this.#commands[index + 1]?.pageSeq ?? {
      doc: place.doc,
      seq: Number.POSITIVE_INFINITY
    }
    this.#windowEnd = next
    this.#recordedReturn = until !== undefined
    // A command that waited on the page recorded where it returned: what came after that is not its to wait for.
    this.#waitEnd =
      until && compareOrderPlace(until, next) < 0 ? until : undefined
    const end = this.#windowEnd
    return this.#serially(async () => {
      await this.#releaseThrough(place, false)
      await this.#checkBeforeCommand(command, place)
      await onPlaced?.()
      if (isInputDispatchingCommand(command) && this.#inputBefore(end)) {
        await this.#releaseReadyBefore(end)
      }
    })
  }

  /**
   * Before a command that sends input. Its place is read before it runs, so what reached the page between that read and
   * its input was recorded after the place but before the input; released here, it stays ahead of the input. Only what
   * already exists qualifies, since the command cannot have caused it: an answer whose request is held, a timer or frame
   * the page holds. The first event that does not exist yet (a timer a `pointerdown` handler sets, say) ends it, and it
   * and what follows wait for the command, as before.
   */
  async #releaseReadyBefore(end: PageSeq): Promise<void> {
    while (this.#next < this.#events.length) {
      const event = this.#events[this.#next]
      if (compareOrderPlace(event, end) > 0 || event.kind === 'input') {
        return
      }
      if (isAnswer(event)) {
        if (!this.#isHeld(event)) {
          return
        }
        this.#next++
        await this.#release(event)
      } else if (await this.#firedIfHeld(event)) {
        this.#next++
        this.#released++
        this.#testReleased++
      } else {
        return
      }
    }
  }

  /** Fires a timer or frame the page already holds; false, with nothing skipped, when it does not hold it yet. */
  async #firedIfHeld(event: OrderEvent): Promise<boolean> {
    const page = this.#page
    const doc = page ? await this.#pageDocOf(page, event) : LEFT
    if (!page || typeof doc === 'string') {
      return false
    }
    const result = await page.step({ step: 'fire', event, doc })
    if (!result?.seen) {
      return false
    }
    this.#saw(event, result, doc)
    this.#lastReleased.set(doc, describeEvent(event))
    return true
  }

  /** A released event the page saw: checked against the recording, and a warning if its handlers were still reading. */
  #saw(event: OrderEvent, result: OrderReplayResult, doc: number): void {
    this.#checkEvent(event, result, doc)
    if (!result.settled) {
      this.#log(
        'warn',
        `ordered replay: ${describeEvent(event)} still had handlers reading a body after ${ORDER_REPLAY_SETTLE_MS / 1000} s; the next event is released anyway`
      )
    }
  }

  /** Whether the request an answer goes to is already held, without taking it (`#heldNow`). */
  #isHeld(event: OrderEvent): boolean {
    const key = replayRequestKey(event.method ?? 'GET', event.url ?? '')
    const call = event.call ?? 0
    const taken = this.#takenCalls.get(`${event.doc} ${key}`) ?? new Set()
    const index = call - [...taken].filter((done) => done < call).length
    return this.#held.get(key)?.[index] !== undefined
  }

  /** Whether the next input the recording's page saw comes no later than `end`. */
  #inputBefore(end: PageSeq): boolean {
    for (let i = this.#next; i < this.#events.length; i++) {
      const event = this.#events[i]
      if (compareOrderPlace(event, end) > 0) {
        return false
      }
      if (event.kind === 'input') {
        return true
      }
    }
    return false
  }

  /** Whether the running command's recording noted where it returned: a command that only may wait on the page is
   *  given what it waited for only then, since without that mark the window runs past what it read. */
  recordedWhereItReturned(): boolean {
    return this.#recordedReturn
  }

  /** While a command waits on the page: releases what the recording's page saw while it ran, up to the next input,
   *  which only the command after it can cause. */
  whileWaiting(): Promise<void> {
    const end = this.#waitEnd ?? this.#windowEnd
    return end
      ? this.#serially(() => this.#releaseThrough(end, true))
      : Promise.resolve()
  }

  /**
   * Before input no row places (a Selenium action sequence): releases the inputs earlier such sequences caused, then
   * what the page saw up to its next input, which this one may cause. An earlier sequence's input counts only once the
   * page reports it saw it: a move or a pause causes none, and its sequence must not take the click the next one sends.
   */
  beforeUnplacedInput(): Promise<void> {
    const end = this.#windowEnd
    return this.#serially(async () => {
      while (
        this.#unplacedSequences > 0 &&
        this.#events[this.#next]?.kind === 'input'
      ) {
        if (!(await this.#inputSeen(this.#events[this.#next]))) {
          this.#unplacedSequences = 0
          break
        }
        this.#unplacedSequences--
        this.#next++
        this.#released++
        this.#testReleased++
      }
      if (end) {
        await this.#releaseThrough(end, true)
      }
      this.#unplacedSequences++
    })
  }

  /** Whether the page saw a recorded input, without skipping it when it did not. */
  async #inputSeen(event: OrderEvent): Promise<boolean> {
    const page = this.#page
    const doc = page ? await this.#pageDocOf(page, event) : undefined
    if (!page || typeof doc !== 'number') {
      return false
    }
    const result = await page
      .step({
        step: 'settle',
        event,
        nth: this.#inputIndex(event),
        doc,
        within: INPUT_SEEN_WITHIN_MS
      })
      .catch((err: unknown) => {
        this.#log(
          'info',
          `ordered replay: could not ask the page about ${describeEvent(event)} (${errorMessage(err)})`
        )
        return undefined
      })
    return result?.seen === true
  }

  /** At a test's end: answers every request still held, so none is left waiting on a turn that will not come; resolves
   *  once those answers are sent, or after `BIDI_SETUP_TIMEOUT_MS`. */
  releaseHeld(): Promise<void> {
    const answers = [...this.#held.values()].flatMap((queue) =>
      queue.splice(0).map((held) => held.answer())
    )
    return withTimeout(
      Promise.allSettled(answers).then(() => undefined),
      BIDI_SETUP_TIMEOUT_MS,
      undefined
    )
  }

  /** At the run's end: logs what the replay released and skipped, and removes its preload from every session. */
  async stop(): Promise<void> {
    void this.releaseHeld()
    const skipped = this.#skipped.length
    const left = this.#divergence
      ? `; left the recording: ${this.#divergence.message}`
      : this.#checks
        ? '; followed the recording at every check'
        : ''
    this.#log(
      'info',
      `ordered replay: released ${this.#released} recorded event(s) in order${skipped > 0 ? `, skipped ${skipped} the replay did not reach` : ''}${left}`
    )
    await Promise.all(
      this.#preloads.splice(0).map(({ page, id }) =>
        withTimeout(
          page.removePreloadScript(id),
          BIDI_SETUP_TIMEOUT_MS,
          undefined
        ).catch((err) =>
          // A session that has gone took its preload with it.
          this.#log(
            'info',
            `ordered replay: preload ${id} not removed (${errorMessage(err)})`
          )
        )
      )
    )
  }

  #serially(work: () => Promise<void>): Promise<void> {
    const run = this.#queue.then(work, work)
    this.#queue = run.catch(() => {})
    return run
  }

  async #releaseThrough(place: PageSeq, stopAtInput: boolean): Promise<void> {
    while (this.#next < this.#events.length) {
      const event = this.#events[this.#next]
      if (compareOrderPlace(event, place) > 0) {
        return
      }
      if (stopAtInput && event.kind === 'input') {
        return
      }
      this.#next++
      if (event.kind === 'input') {
        // A placed command released the input; the action sequences before it are accounted for.
        this.#unplacedSequences = 0
      }
      await this.#release(event)
    }
  }

  async #release(event: OrderEvent): Promise<void> {
    const page = this.#page
    if (!page) {
      return
    }
    const doc = await this.#pageDocOf(page, event)
    const outcome =
      typeof doc === 'string'
        ? doc
        : await this.#releaseIn(page, event, doc).catch(errorMessage)
    if (outcome === RELEASED) {
      this.#released++
      this.#testReleased++
      if (typeof doc === 'number') {
        this.#lastReleased.set(doc, describeEvent(event))
      }
    } else {
      // An answer the replay could not place still has to reach the page, or its request waits until the test ends.
      if (isAnswer(event)) {
        void this.#heldNow(event)?.answer()
      }
      this.#skip(event, outcome)
      this.#diverge({
        check: 'event',
        message: `The recording's ${describeEvent(event)} did not happen in the replay: ${outcome}`
      })
    }
  }

  /** Releases one event in the replay's document `doc`; `RELEASED`, or why it was skipped. */
  async #releaseIn(
    page: OrderPage,
    event: OrderEvent,
    doc: number
  ): Promise<string> {
    let result: OrderReplayResult | undefined
    if (isAnswer(event)) {
      const expected = await page.step({ step: 'expect', event, doc })
      if (expected && expected.doc !== doc) {
        return LEFT
      }
      const held = await this.#take(event)
      if (!held) {
        return 'the page never made the request'
      }
      // Sent before the page is asked about it: ChromeDriver runs a BiDi command only once a classic one returns.
      await (event.kind === 'answer' ? held.answer() : held.fail())
      result = await page.step({ step: 'settle', event, doc })
    } else if (event.kind === 'input') {
      result = await page.step({
        step: 'settle',
        event,
        nth: this.#inputIndex(event),
        doc
      })
    } else {
      result = await page.step({ step: 'fire', event, doc })
    }
    if (result?.seen) {
      this.#saw(event, result, doc)
      return RELEASED
    }
    return result && result.doc !== doc ? LEFT : 'the page did not see it'
  }

  /**
   * The replay's document that stands for the recorded event's: the first one the page reports for it that stands for
   * no earlier recorded document. A page still on an earlier document (a navigation not finished) is asked again.
   */
  async #pageDocOf(
    page: OrderPage,
    event: OrderEvent
  ): Promise<number | string> {
    const mapped = this.#docs.get(event.doc)
    if (mapped !== undefined) {
      return mapped
    }
    const deadline = Date.now() + REQUEST_WITHIN_MS
    let lastError: string | undefined
    for (;;) {
      const reported = await page
        .step({ step: 'expect', event })
        .catch((err: unknown) => {
          lastError = errorMessage(err)
          return undefined
        })
      if (reported && !this.#pageDocs.has(reported.doc)) {
        this.#docs.set(event.doc, reported.doc)
        this.#pageDocs.add(reported.doc)
        return reported.doc
      }
      if (Date.now() > deadline) {
        return `no page of the replay took its page’s place${lastError ? ` (${lastError})` : ''}`
      }
      await sleep(DOC_POLL_MS)
    }
  }

  /** Which input of its document the event was: the page counts its own inputs the same way. */
  #inputIndex(event: OrderEvent): number {
    return this.#events.filter(
      (e) => e.kind === 'input' && e.doc === event.doc && e.seq < event.seq
    ).length
  }

  /** The held request the event's call stands for: the page makes a document's calls to one URL in call order, so
   *  call `n` is the held one after the earlier calls still held. Undefined while it has not been made yet. */
  #heldNow(event: OrderEvent): HeldRequest | undefined {
    const key = replayRequestKey(event.method ?? 'GET', event.url ?? '')
    const queue = this.#held.get(key)
    const call = event.call ?? 0
    const taken = this.#takenCalls.get(`${event.doc} ${key}`) ?? new Set()
    const index = call - [...taken].filter((done) => done < call).length
    const held = queue?.[index]
    if (!held || !queue) {
      return undefined
    }
    queue.splice(index, 1)
    taken.add(call)
    this.#takenCalls.set(`${event.doc} ${key}`, taken)
    return held
  }

  async #take(event: OrderEvent): Promise<HeldRequest | undefined> {
    const deadline = Date.now() + REQUEST_WITHIN_MS
    for (;;) {
      const held = this.#heldNow(event)
      if (held || Date.now() > deadline) {
        return held
      }
      await sleep(POLL_MS)
    }
  }

  /** Whether the recording says what its pages looked like, which the checks need; an older recording does not. */
  #recordsFootprints(order: ReplayOrder, log: CaptureCallLog): boolean {
    if (checksPages({ orderEvents: order.events, commands: order.commands })) {
      return true
    }
    log(
      'info',
      'ordered replay: the recording does not say what its pages looked like, so the page is not compared with it'
    )
    return false
  }

  /** The page before a released event, and what it did since the last, against the recording's. */
  #checkEvent(event: OrderEvent, result: OrderReplayResult, doc: number): void {
    if (!this.#checks || this.#divergence) {
      return
    }
    const after = afterWhat(this.#lastReleased.get(doc))
    const before = describeEvent(event)
    if (event.dom && result.dom && event.dom !== result.dom) {
      this.#diverge({
        check: 'dom',
        message: `The page ${after} differs from the recording (found before ${before})`
      })
      return
    }
    if (!result.effects) {
      // The page kept no record of this event, so there is nothing to compare what it did with.
      return
    }
    const recorded = event.effects ?? []
    const replayed = result.effects
    const at = Math.max(recorded.length, replayed.length)
    for (let i = 0; i < at; i++) {
      if (
        !sameOrderEffect(recorded[i], replayed[i], (now, was) =>
          this.#standsFor.has(`${now} ${was}`)
        )
      ) {
        this.#diverge({
          check: 'effects',
          message: `${after[0].toUpperCase()}${after.slice(1)}, the recording's page ${didWhat(recorded[i])} where the replay's page ${didWhat(replayed[i])} (before ${before})`
        })
        return
      }
    }
    this.#reportChecked()
  }

  /** The page just before a command, against what it looked like when the recording placed the command. */
  async #checkBeforeCommand(command: string, place: PageSeq): Promise<void> {
    const page = this.#page
    const mapped = this.#docs.get(place.doc)
    // Only the replay's first page stands in for an unmapped one: a later page may be one a navigation is leaving.
    const unmappable = mapped === undefined && this.#docs.size > 0
    if (
      !this.#checks ||
      this.#divergence ||
      !place.dom ||
      !page ||
      unmappable
    ) {
      return
    }
    const now = await page
      .step({ step: 'state', ...(mapped === undefined ? {} : { doc: mapped }) })
      .catch((err) => {
        this.#log(
          'info',
          `ordered replay: could not read the page before ${command} (${errorMessage(err)})`
        )
        return undefined
      })
    if (!now?.seen || !now.dom) {
      return
    }
    if (mapped === undefined) {
      this.#docs.set(place.doc, now.doc)
      this.#pageDocs.add(now.doc)
    }
    if (now.dom !== place.dom) {
      this.#diverge({
        check: 'dom',
        message: `The page before ${command} differs from the recording (${afterWhat(this.#lastReleased.get(now.doc))})`
      })
      return
    }
    this.#reportChecked()
  }

  /** A check ran and found the page as the recording's. */
  #reportChecked(): void {
    this.#testChecked = true
  }

  #diverge(divergence: ReplayDivergence): void {
    if (!this.#checks || this.#divergence) {
      return
    }
    this.#divergence = divergence
    this.#testDivergence = divergence
    this.#testChecked = true
    this.#log(
      'warn',
      `ordered replay: ${divergence.message}; the rest of the run replays without checks`
    )
  }

  #skip(event: OrderEvent, why: string): void {
    this.#skipped.push(describeEvent(event))
    this.#testSkipped.push(describeEvent(event))
    this.#log('warn', `ordered replay: skipped ${describeEvent(event)}: ${why}`)
  }
}
