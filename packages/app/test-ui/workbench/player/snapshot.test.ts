import {
  noteWorker,
  type CommandLog,
  type Metadata,
  type MetadataBySession,
  type TracePlayerFrame
} from '@wdio/devtools-shared'

import {
  commandContext,
  framesContext,
  metadataBySessionContext,
  metadataContext,
  mutationContext,
  playerArchiveContext,
  type PlayerArchive,
  recordingsContext,
  type Recording
} from '@/controller/context.js'
// The collector itself, by path: `packages/app` deliberately does not depend on
// `packages/script`, so there is no alias for it. Imported here — and only here —
// so the boolean-attribute cases below replay records the CAPTURE produced
// rather than ones this spec wrote out for it.
import {
  MUTATION_OBSERVER_CONFIG,
  serializeMutation,
  shouldCapture
} from '../../../../script/src/mutations.js'
import type { SimplifiedVNode } from '@wdio/devtools-script/types'
import { REF_ATTR } from '../../../../script/src/utils.js'
import { mutationForCommand } from '@components/browser/mutation-at-command.js'
import '@components/browser/snapshot.js'
import type { DevtoolsSelectorTester } from '@components/browser/selector-tester.js'
import { TRY_SELECTOR_EVENT } from '@/controller/constants.js'

import { commandLog, mutation } from '../../support/builders.js'
import { mountWithContext, settle } from '../../support/mount.js'
import { playerArchive } from '../../support/trace-archive.js'
import { shadow, shadowAll, text, texts } from '../../support/queries.js'
import {
  CANCEL_ARIA_LABEL,
  CANCEL_TEXT,
  FLASH_TEXT,
  LOGIN_LABEL,
  LOGIN_XPATH,
  NOTICE_LEAD,
  NOTICE_TAIL,
  NOTICE_TAIL_UPDATED,
  NOTICE_WHO,
  REF,
  STALE_USERNAME,
  TYPED_USERNAME,
  UNNAMED_LABEL,
  USERNAME_PLACEHOLDER
} from './captured-pages.js'
import {
  CAPTURED_VIEWPORT,
  deviceMetadata,
  domlessTrace,
  landscapeTrace,
  LOGIN_SHOT,
  LOGIN_URL,
  loginTrace,
  looseTextTrace,
  METADATA_URL,
  metadataForViewport,
  orphanTrace,
  overlayLabelTrace,
  tallPageTrace,
  PORTRAIT_CAPTURE,
  portraitTrace,
  preCaptureTrace,
  RECORDING,
  recordedSessionMetadata,
  SECURE_SHOT,
  SECURE_URL,
  textNodeTrace,
  type TextTrace,
  type TraceScenario,
  urllessTrace,
  urlMetadata,
  validationTrace,
  VIDEO_SESSION_ID,
  viewportlessMetadata,
  viewportMetadata
} from './fixtures.js'

const TAG = 'wdio-devtools-browser'
const ADDRESS_BAR = 'header .truncate'
const SCREENSHOT = '.screenshot-overlay img'
/** Box the capture is fitted into, and the one that clips whatever overflows. */
const SCREENSHOT_PANE = '.screenshot-overlay'
const PLACEHOLDER = 'wdio-devtools-placeholder'
const SCREENCAST = 'wdio-devtools-screencast-player'
const VIEW_BUTTON = '.view-toggle button'
/** One option per recording the player holds — rendered from the second on. */
const RECORDING_OPTION = '.video-select option'
const SELECTOR_BAR = 'wdio-devtools-selector-tester'
const OVERLAY_TOGGLE = 'button[title^="Outline the elements"]'
/** Boxes `element-overlay` draws inside the replayed page. */
const OVERLAY_BOX = '.__wdio-el-overlay__'
/** Single outline the player draws for a hovered mutation or a11y row. */
const HIGHLIGHT_BOX = '.__mutation-highlight__'

type Browser = HTMLElementTagNameMap[typeof TAG]

interface Inputs {
  commands?: CommandLog[]
  mutations?: TraceMutation[]
  metadata?: Metadata
  metadataBySession?: MetadataBySession
  frames?: TracePlayerFrame[]
  archive?: PlayerArchive
  recordings?: Recording[]
}

function mountBrowser(inputs: Inputs = {}): Promise<Browser> {
  return mountWithContext<Browser>(TAG, [
    { context: commandContext, value: inputs.commands ?? [] },
    { context: mutationContext, value: inputs.mutations ?? [] },
    { context: metadataContext, value: inputs.metadata ?? viewportMetadata },
    {
      context: metadataBySessionContext,
      value: inputs.metadataBySession ?? {}
    },
    { context: framesContext, value: inputs.frames ?? [] },
    { context: playerArchiveContext, value: inputs.archive },
    { context: recordingsContext, value: inputs.recordings ?? [] }
  ])
}

const replayDoc = (el: Browser): Document | null =>
  el.iframe?.contentDocument ?? null

/** rAF-paced poll. A replay resolves across several microtasks plus a frame, so
 *  awaiting one render cannot observe its result. */
async function waitFor<T>(
  probe: () => T | null | undefined,
  what: string
): Promise<T> {
  const deadline = Date.now() + 4000
  while (Date.now() < deadline) {
    const value = probe()
    if (value) {
      return value
    }
    await new Promise<number>((resolve) => requestAnimationFrame(resolve))
  }
  throw new Error(`Timed out waiting for ${what}`)
}

/** The replayed document, once the mount's own first rebuild has landed. */
function replayedPage(el: Browser): Promise<Document> {
  return waitFor(() => {
    const doc = replayDoc(el)
    return doc?.body?.firstElementChild ? doc : null
  }, 'the initial DOM replay')
}

/** Runs `act`, then resolves with the rebuilt document. Every replay re-renders
 *  from the document anchor it resolves to, so a fresh `documentElement` is the
 *  signal that the selection's anchor has been applied — the mutations that
 *  follow it in the window land later, which is what `waitUntil` is for. */
async function replayAfter(el: Browser, act: () => void): Promise<Document> {
  const previous = replayDoc(el)?.documentElement
  act()
  return waitFor(() => {
    const doc = replayDoc(el)
    return doc && doc.documentElement !== previous ? doc : null
  }, 'the replayed document to be rebuilt')
}

/**
 * rAF-paced poll for a condition — state a truthy probe cannot express
 * (`value === ''`). The first check is deferred by one frame deliberately: a
 * replay walks the mutations after its anchor across microtasks, so a
 * synchronous read lands on a half-applied page. One frame is enough because
 * that walk never yields to the task queue.
 */
async function waitUntil(cond: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 4000
  while (Date.now() < deadline) {
    await new Promise<number>((resolve) => requestAnimationFrame(resolve))
    if (cond()) {
      return
    }
  }
  throw new Error(`Timed out waiting for ${what}`)
}

const selectCommand = (command: CommandLog) =>
  window.dispatchEvent(new CustomEvent('show-command', { detail: { command } }))

const selectMutation = (entry: TraceMutation) =>
  window.dispatchEvent(
    new CustomEvent('app-mutation-select', { detail: entry })
  )

const hoverMutation = (entry: TraceMutation | null) =>
  window.dispatchEvent(
    new CustomEvent('app-mutation-highlight', { detail: entry })
  )

const revealFromA11y = (selector: string) =>
  window.dispatchEvent(
    new CustomEvent('a11y-highlight', { detail: { selector } })
  )

/** How many elements an XPath locator matches, straight from the browser's own
 *  engine — `ORDERED_NODE_SNAPSHOT_TYPE`. */
function matchCount(doc: Document, expression: string): number {
  return doc.evaluate(
    expression,
    doc,
    null,
    XPathResult.ORDERED_NODE_SNAPSHOT_TYPE,
    null
  ).snapshotLength
}

/** A new list, as the context hands the player when a session's video is ready. */
function recordingArrives(): void {
  const el = document.querySelector<Browser>(TAG)!
  el.recordings = [
    ...el.recordings,
    { sessionId: VIDEO_SESSION_ID, ...RECORDING }
  ]
}

function input(doc: Document, selector: string): HTMLInputElement {
  const el = doc.querySelector<HTMLInputElement>(selector)
  if (!el) {
    throw new Error(`No ${selector} in the replayed page`)
  }
  return el
}

/** The element as a re-parse of its own markup yields it — what an export, a
 *  copy-as-HTML or any other re-serialization of the replayed page reads, and the
 *  only reader that tells a boolean attribute's PRESENCE from its value. */
function reparse(el: HTMLElement, selector: string): HTMLInputElement {
  const parsed = new DOMParser()
    .parseFromString(el.outerHTML, 'text/html')
    .querySelector<HTMLInputElement>(selector)
  if (!parsed) {
    throw new Error(`No ${selector} in the re-parsed markup`)
  }
  return parsed
}

const boxesIn = (el: Browser, selector: string) =>
  Array.from(replayDoc(el)?.querySelectorAll<HTMLElement>(selector) ?? [])

/** The timestamp `support/builders.ts` stamps, so a record serialized here lands
 *  in the same replay window as the built ones beside it. */
const BUILDER_TIMESTAMP = mutation().timestamp

/**
 * One attribute mutation as the COLLECTOR puts it on the wire: `markup` is
 * mutated under `packages/script`'s own observer config, serialized by its own
 * serializer, then JSON round-tripped — which is where a field the capture left
 * undefined becomes an absent one, the only difference between a removed
 * attribute and one present with an empty value.
 */
function capturedAttributeMutation(
  ref: string,
  markup: string,
  mutate: (el: HTMLInputElement) => void
): TraceMutation {
  const host = document.createElement('div')
  host.innerHTML = markup
  const el = host.firstElementChild as HTMLInputElement
  el.setAttribute(REF_ATTR, ref)
  document.body.append(host)
  const observer = new MutationObserver(() => {})
  try {
    observer.observe(el, MUTATION_OBSERVER_CONFIG)
    mutate(el)
    // Synchronous, so the records are here without waiting on the microtask the
    // observer would otherwise deliver them in.
    const records = observer.takeRecords().filter(shouldCapture)
    if (records.length !== 1) {
      throw new Error(`Captured ${records.length} records, expected exactly 1`)
    }
    return JSON.parse(
      JSON.stringify(serializeMutation(records[0], BUILDER_TIMESTAMP))
    ) as TraceMutation
  } finally {
    observer.disconnect()
    host.remove()
  }
}

describe('wdio-devtools-browser', () => {
  describe('document replay', () => {
    it('rebuilds the iframe document from the captured document anchor', async () => {
      const el = await mountBrowser(loginTrace)
      const doc = await replayedPage(el)

      expect(doc.querySelector('form#login')).toBeTruthy()
      expect(doc.querySelectorAll('input')).toHaveLength(5)
      expect(doc.querySelector('button#submit')).toBeTruthy()
      expect(doc.body.getAttribute('data-wdio-ref')).toBe(REF.body)
    })

    // Firefox loads a new frame a moment after it is there, and drops what was drawn until then.
    it('draws the page again when the frame loads another document', async () => {
      const el = await mountBrowser(loginTrace)
      const drawn = await replayedPage(el)

      el.iframe!.src = 'about:blank?another'
      const doc = await waitFor(() => {
        const next = replayDoc(el)
        return next !== drawn && next?.querySelector('form#login') ? next : null
      }, 'the page to be drawn again')

      expect(doc.querySelectorAll('input')).toHaveLength(5)
    })

    it('never replays the captured page scripts', async () => {
      const el = await mountBrowser(loginTrace)
      const doc = await replayedPage(el)

      expect(doc.querySelectorAll('script')).toHaveLength(0)
    })

    it('resolves the replayed page against the captured page URL', async () => {
      const el = await mountBrowser(loginTrace)
      const doc = await replayedPage(el)

      expect(doc.querySelector('base')?.getAttribute('href')).toBe(LOGIN_URL)
    })

    it('shows the captured page URL in the address bar', async () => {
      const el = await mountBrowser(loginTrace)
      await replayedPage(el)
      await settle(el)

      expect(text(shadow(el, ADDRESS_BAR))).toBe(LOGIN_URL)
    })

    it('replays on the FIRST selection made after a recording arrives', async () => {
      // A recording switches the view to video on its own, and in video mode the
      // template renders the player and NO iframe. Selecting a command used to
      // replay into that missing iframe and leave the pane blank, so the row had
      // to be clicked twice — and since every run with a screencast auto-switches,
      // the first row clicked after any run hit it.
      const el = await mountBrowser(loginTrace)
      await replayedPage(el)
      recordingArrives()
      await settle(el)

      const doc = await replayAfter(el, () => selectCommand(loginTrace.submit))

      expect(doc.querySelector('#flash')).toBeTruthy()
    })

    it('shows the DOM of the first capture before any command is selected', async () => {
      const el = await mountBrowser(loginTrace)
      const doc = await replayedPage(el)

      // The later anchor is the secure page, so this proves it is not replaying
      // the newest capture it has.
      expect(doc.querySelector('#flash')).toBeNull()
      expect(input(doc, '#username').value).toBe(STALE_USERNAME)
    })
  })

  describe('live run', () => {
    /** The run's mutations arriving over the socket: the list the preview holds grows to `list`. */
    const arrive = async (el: Browser, list: TraceMutation[]) => {
      el.mutations = list
      el.requestUpdate()
      await settle(el)
    }
    const typedOnLogin = [
      loginTrace.loginDocument,
      loginTrace.usernameCleared,
      loginTrace.usernameTyped
    ]

    it('follows the page as its mutations arrive, not the document it started as', async () => {
      const el = await mountBrowser({ ...loginTrace, mutations: [] })
      await arrive(el, typedOnLogin)
      await waitUntil(
        () =>
          replayDoc(el)?.querySelector<HTMLInputElement>('#username')?.value ===
          TYPED_USERNAME,
        'the typed value the run has reached'
      )

      await arrive(el, loginTrace.mutations)
      await waitFor(
        () => replayDoc(el)?.querySelector('#flash'),
        'the page the run navigated to'
      )
    })

    it('stays on a command selected before the run captured anything', async () => {
      const el = await mountBrowser({ ...loginTrace, mutations: [] })
      selectCommand(loginTrace.findUsername)
      await settle(el)

      await arrive(el, loginTrace.mutations)
      // Long enough for a follow step to have landed, had one been taken.
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(replayDoc(el)?.querySelector('#flash')).toBeNull()
    })

    it('stays on a selected command while the run keeps going', async () => {
      const el = await mountBrowser({ ...loginTrace, mutations: [] })
      await arrive(el, typedOnLogin)
      await waitUntil(
        () =>
          replayDoc(el)?.querySelector<HTMLInputElement>('#username')?.value ===
          TYPED_USERNAME,
        'the typed value the run has reached'
      )
      const doc = await replayAfter(el, () =>
        selectCommand(loginTrace.findUsername)
      )

      await arrive(el, loginTrace.mutations)
      // Long enough for a follow step to have landed, had one been taken.
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(doc.querySelector('#flash')).toBeNull()
      expect(replayDoc(el)?.querySelector('#flash')).toBeNull()
    })

    // Regression: Run failed keeps the pages of the tests it leaves alone, and the page stayed on the last one selected.
    it('follows a rerun that keeps the pages of the other tests', async () => {
      const kept = { ...loginTrace.loginDocument }
      const own = { ...loginTrace.securePageDocument }
      const watched = { ...loginTrace.submit }
      const notShown = { ...loginTrace.securePageDocument }
      noteWorker([kept], 1)
      noteWorker([own, watched], 2)
      const el = await mountBrowser({ ...loginTrace, mutations: [kept] })
      selectMutation(kept)
      await settle(el)

      // The step it is on is of a test that does not run again.
      const passed = { ...loginTrace.findUsername }
      noteWorker([passed, notShown], 1)
      Object.assign(el, { watched: passed, follows: false })
      await settle(el)
      el.follows = true
      await arrive(el, [kept, notShown])
      await new Promise((resolve) => setTimeout(resolve, 200))
      expect(replayDoc(el)?.querySelector('#username')).not.toBeNull()

      Object.assign(el, { watched, commands: [watched] })
      await arrive(el, [kept, notShown, own])
      await waitFor(
        () => replayDoc(el)?.querySelector('#flash'),
        'the page of the test that runs again'
      )

      selectMutation(kept)
      await waitFor(
        () => replayDoc(el)?.querySelector('#username'),
        'the selected page'
      )
      await arrive(el, [kept, notShown, own, { ...own }])
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(replayDoc(el)?.querySelector('#flash')).toBeNull()
    })
  })

  // Regression: one worker's page stayed up under the name of the other worker's test.
  it("shows a watched worker's own page only, once it has recorded one", async () => {
    const other = { ...loginTrace.loginDocument }
    const own = { ...loginTrace.loginDocument }
    const watchedBy = (worker: number, screenshot?: string): CommandLog => {
      const row = { ...loginTrace.findUsername, screenshot }
      noteWorker([row], worker)
      return row
    }
    noteWorker([other], 1)
    noteWorker([own], 2)
    const el = await mountBrowser({ ...loginTrace, mutations: [] })
    const show = async (watched: CommandLog, list: TraceMutation[]) => {
      Object.assign(el, { watched, commands: [watched], mutations: list })
      el.requestUpdate()
      await settle(el)
    }

    await show(watchedBy(1), [other])
    await waitFor(
      () => replayDoc(el)?.querySelector('#username'),
      "the first worker's page"
    )

    await show(watchedBy(2, SECURE_SHOT), [other])
    expect(shadow(el, 'iframe')).toBeNull()
    expect(
      shadow(el, '.screenshot-overlay img')?.getAttribute('src')
    ).toContain(SECURE_SHOT)

    await show(watchedBy(2), [other, own])
    await waitFor(
      () => replayDoc(el)?.querySelector('#username'),
      "the watched worker's page"
    )
  })

  // Regression: each page a followed run opened showed without its styles first, in place of the one on screen.
  it('keeps the page before on screen until the next one can be seen', async () => {
    const el = await mountBrowser({ ...loginTrace, mutations: [] })
    const arrive = async (list: TraceMutation[]) => {
      el.mutations = list
      el.requestUpdate()
      await settle(el)
    }
    const before = () => shadow<HTMLIFrameElement>(el, 'iframe.before')
    await arrive([loginTrace.loginDocument])
    await waitUntil(
      () => shadow(el, PLACEHOLDER)!.hasAttribute('done'),
      'the first page'
    )
    expect(before()).toBeNull()

    await arrive([loginTrace.loginDocument, loginTrace.securePageDocument])
    await waitFor(before, 'the page before, over the next one')
    expect(before()!.contentDocument!.querySelector('#username')).not.toBeNull()
    expect(el.iframe!.contentDocument!.querySelector('#username')).toBeNull()
    await waitUntil(() => before() === null, 'the page before to go')
    expect(shadowAll(el, 'iframe').length).toBe(1)
    expect(el.iframe!.contentDocument!.querySelector('#flash')).not.toBeNull()
  })

  it('covers the page of another browser while the one in front has none', async () => {
    const other = { ...loginTrace.loginDocument }
    const [first, second] = [1, 2].map((worker) => {
      const row = { ...loginTrace.findUsername, screenshot: undefined }
      noteWorker([row], worker)
      return row
    })
    noteWorker([other], 1)
    const el = await mountBrowser({ ...loginTrace, mutations: [] })
    const show = async (watched: CommandLog) => {
      Object.assign(el, {
        watched,
        several: true,
        commands: [first, second],
        mutations: [other]
      })
      el.requestUpdate()
      await settle(el)
    }
    const isSeen = () => shadow(el, PLACEHOLDER)!.hasAttribute('done')
    await show(first)
    await waitUntil(isSeen, 'the first page')

    await show(second)
    expect(isSeen()).toBe(false)
    expect(text(shadow(el, ADDRESS_BAR))).toBe('')
    await show(first)
    await waitUntil(isSeen, 'the first page again')
  })

  describe('form state', () => {
    it('replays the text the test typed into the input', async () => {
      const el = await mountBrowser(loginTrace)
      await replayedPage(el)

      const doc = await replayAfter(el, () =>
        selectCommand(loginTrace.typeUsername)
      )
      await waitUntil(
        () => input(doc, '#username').value === TYPED_USERNAME,
        'the typed value to replay'
      )

      const username = input(doc, '#username')
      expect(username.value).toBe(TYPED_USERNAME)
      expect(username.getAttribute('value')).toBe(TYPED_USERNAME)
    })

    it('replays a field cleared back to empty', async () => {
      const el = await mountBrowser(loginTrace)
      await replayedPage(el)

      const doc = await replayAfter(el, () =>
        selectMutation(loginTrace.usernameCleared)
      )
      // Only the clear can produce this: the page was captured prefilled.
      await waitUntil(
        () => input(doc, '#username').value === '',
        'the cleared field to replay'
      )

      expect(input(doc, '#username').value).toBe('')
    })

    it('ticks the checkbox the test checked', async () => {
      const el = await mountBrowser(loginTrace)
      await replayedPage(el)

      const doc = await replayAfter(el, () =>
        selectMutation(loginTrace.rememberChecked)
      )
      await waitUntil(
        () => input(doc, '#remember').checked,
        'the checkbox to be ticked by the replay'
      )

      expect(input(doc, '#remember').checked).toBe(true)
    })

    it('unticks a checkbox whose captured state is false', async () => {
      const el = await mountBrowser(loginTrace)
      await replayedPage(el)

      const doc = await replayAfter(el, () =>
        selectMutation(loginTrace.rememberUnchecked)
      )
      // The typed username is the signal that the window replayed — the page was
      // captured with a different one. It cannot be keyed on the checkbox: the
      // captured box is unticked too. What makes the assertion below unambiguous
      // is the fixture TICKING the box earlier in the same window, so an unticked
      // box here can only be this mutation's work.
      await waitUntil(
        () => input(doc, '#username').value === TYPED_USERNAME,
        'the replay window to be applied'
      )

      const remember = input(doc, '#remember')
      // The rendered field...
      expect(remember.checked).toBe(false)
      // ...and its markup agree. `checked` is a BOOLEAN content attribute — its
      // presence means checked whatever the value — so a captured "false" has to
      // remove it; written verbatim, the markup reads as TICKED while the
      // property says otherwise, and everything that re-serializes the page
      // (export, copy-as-HTML, outerHTML round-trip) carries the lie. Asserted
      // through a real re-parse rather than the attribute's spelling.
      expect(remember.getAttribute('checked')).toBeNull()
      expect(reparse(remember, '#remember').checked).toBe(false)
    })

    it('moves the radio selection to the option the test picked', async () => {
      const el = await mountBrowser(loginTrace)
      await replayedPage(el)

      const doc = await replayAfter(el, () =>
        selectMutation(loginTrace.planSelected)
      )
      await waitUntil(
        () => input(doc, '#plan-member').checked,
        'the radio move to replay'
      )

      expect(input(doc, '#plan-member').checked).toBe(true)
      expect(input(doc, '#plan-guest').checked).toBe(false)
    })

    it('carries on replaying when a mutation targets an element that is not on the page', async () => {
      const el = await mountBrowser(orphanTrace)
      await replayedPage(el)

      const doc = await replayAfter(el, () =>
        selectMutation(orphanTrace.usernameTyped)
      )
      await waitUntil(
        () => input(doc, '#username').value === TYPED_USERNAME,
        'the mutation after the orphan to replay'
      )

      expect(input(doc, '#username').value).toBe(TYPED_USERNAME)
    })
  })

  /**
   * `checked` is the boolean attribute the collector actually emits state for
   * (`String(el.checked)` on every input/change), but nothing about the replay is
   * checkbox-specific — every boolean attribute reaches the same code, so these
   * cases drive the general shape through `disabled` and `readonly` on a text
   * field and through a cleared `checked` on the captured radio.
   */
  /**
   * Replays one attribute mutation on the login page. The typed username rides
   * along as the signal that the window landed — the attribute under test cannot
   * be that signal, since it is what the assertions read.
   */
  async function replayMutation(entry: TraceMutation): Promise<Document> {
    const el = await mountBrowser({
      commands: loginTrace.commands,
      mutations: [loginTrace.loginDocument, loginTrace.usernameTyped, entry]
    })
    await replayedPage(el)
    const doc = await replayAfter(el, () => selectMutation(entry))
    await waitUntil(
      () => input(doc, '#username').value === TYPED_USERNAME,
      'the replay window to be applied'
    )
    return doc
  }

  const replayAttributeOn = (
    target: string,
    attributeName: string,
    attributeValue?: string
  ) => replayMutation(mutation({ target, attributeName, attributeValue }))

  describe('boolean attributes', () => {
    /**
     * `disabled="false"` is invalid markup that browsers still honour, because a
     * boolean attribute is active whenever PRESENT. Asserted here on a plain
     * element rather than taken on trust, since the replay rule below is only
     * right if this is — if a browser read the value instead, the captured page
     * would have been enabled and keeping the attribute would be the bug.
     */
    it('is the browser, not this replay, that reads a present `disabled=false` as disabled', () => {
      const probe = document.createElement('input')
      probe.setAttribute('disabled', 'false')

      expect(probe.disabled).toBe(true)
    })

    it('keeps a non-checked boolean attribute the page set to "false"', async () => {
      const doc = await replayAttributeOn(REF.username, 'disabled', 'false')

      // Only the page can have put `disabled="false"` on the wire, and that field
      // IS disabled — so the replay keeps it. Dropping it replayed a control the
      // capture recorded as disabled as an enabled one. Presence is asserted, not
      // the value: the replay normalizes it to `''`, which reads identically.
      const username = input(doc, '#username')
      expect(username.hasAttribute('disabled')).toBe(true)
      expect(username.disabled).toBe(true)
      expect(reparse(username, '#username').disabled).toBe(true)
    })

    it('drops the checked state the capture recorded as false', async () => {
      // `checked` is the one boolean attribute the collector reports as a
      // property state (`String(el.checked)`), so here "false" means unchecked.
      const doc = await replayAttributeOn(REF.planGuest, 'checked', 'false')

      const guest = input(doc, '#plan-guest')
      expect(guest.getAttribute('checked')).toBeNull()
      expect(guest.checked).toBe(false)
      expect(reparse(guest, '#plan-guest').checked).toBe(false)
    })

    it('removes a boolean attribute a mutation carries no value for', async () => {
      // The captured radio has `checked="checked"`, so the removal is observable:
      // a cleared attribute written as an empty one stays present and keeps
      // reading as checked.
      const doc = await replayAttributeOn(REF.planGuest, 'checked')

      const guest = input(doc, '#plan-guest')
      expect(guest.getAttribute('checked')).toBeNull()
      expect(guest.checked).toBe(false)
      expect(reparse(guest, '#plan-guest').checked).toBe(false)
    })

    it('keeps a boolean attribute the capture carries with an empty value', async () => {
      // `<input readonly>` reaches the wire as an empty value, so empty is the
      // PRESENT state — reading the string for truthiness would drop it.
      const doc = await replayAttributeOn(REF.username, 'readonly', '')

      const username = input(doc, '#username')
      expect(username.readOnly).toBe(true)
      expect(reparse(username, '#username').readOnly).toBe(true)
    })

    /**
     * The same two states, on records `packages/script` serialized rather than
     * ones written out above — the join that makes this a round trip. A capture
     * coercing a removed attribute to `''` (what `getAttribute() || ''` does)
     * emits the shape `<input readonly>` emits, so the removal case below is the
     * one assertion that fails for it; the empty-value case is its control and
     * has to keep passing, since a capture omitting BOTH would also "fix" the
     * removal while losing the presence signal.
     */
    describe('as the collector serializes them', () => {
      it('removes an attribute the captured page removed', async () => {
        // The captured radio arrives with `checked`, so the removal is
        // observable: a cleared attribute serialized as an empty one stays
        // present and keeps reading as checked.
        const doc = await replayMutation(
          capturedAttributeMutation(REF.planGuest, '<input checked>', (el) =>
            el.removeAttribute('checked')
          )
        )

        const guest = input(doc, '#plan-guest')
        expect(guest.getAttribute('checked')).toBeNull()
        expect(guest.checked).toBe(false)
        expect(reparse(guest, '#plan-guest').checked).toBe(false)
      })

      it('keeps an attribute the captured page set to an empty value', async () => {
        const doc = await replayMutation(
          capturedAttributeMutation(REF.username, '<input>', (el) =>
            el.setAttribute('readonly', '')
          )
        )

        const username = input(doc, '#username')
        expect(username.readOnly).toBe(true)
        expect(reparse(username, '#username').readOnly).toBe(true)
      })
    })
  })

  /**
   * Removal has to survive for attributes that are NOT boolean too. `aria-label`
   * is the case with a consequence a reader can see: `#cancel` is captured with
   * one, and the element overlay names a box by `aria-label` BEFORE its visible
   * text — so an `aria-label=""` left behind by a coerced removal names the
   * button `''` instead of letting `Cancel` name it.
   */
  describe('non-boolean attributes', () => {
    it('removes a non-boolean attribute a mutation carries no value for', async () => {
      const doc = await replayAttributeOn(REF.cancel, 'aria-label')

      const cancel = doc.querySelector('#cancel')!
      expect(cancel.getAttribute('aria-label')).toBeNull()
      expect(cancel.outerHTML).not.toContain('aria-label')
    })

    it('removes a non-boolean attribute the captured page removed', async () => {
      const doc = await replayMutation(
        capturedAttributeMutation(
          REF.cancel,
          `<button aria-label="${CANCEL_ARIA_LABEL}"></button>`,
          (el) => el.removeAttribute('aria-label')
        )
      )

      const cancel = doc.querySelector('#cancel')!
      expect(cancel.getAttribute('aria-label')).toBeNull()
    })

    it('keeps a non-boolean attribute the captured page set to an empty value', async () => {
      const doc = await replayAttributeOn(REF.cancel, 'aria-label', '')

      // The control: an empty value is a value. A fix that removed on `''` too
      // would pass the two cases above while losing this distinction.
      expect(doc.querySelector('#cancel')!.getAttribute('aria-label')).toBe('')
    })

    it('writes a non-boolean attribute the captured page changed', async () => {
      const doc = await replayAttributeOn(REF.cancel, 'aria-label', 'Go back')

      expect(doc.querySelector('#cancel')!.getAttribute('aria-label')).toBe(
        'Go back'
      )
    })
  })

  /**
   * `value` is the one non-boolean attribute with a live PROPERTY behind it, and
   * the two are only coupled while the field is pristine — once anything assigns
   * the property, removing the attribute no longer changes what the field shows.
   * That is a browser rule, not ours (probed in the first case below), and it is
   * why removal leaves the property alone: the replay assigns it exactly when the
   * collector reported field state, which is exactly when the captured field had
   * been typed into and was therefore dirty itself.
   */
  describe('a removed `value` attribute', () => {
    /** Replays `entry` with a trailing checkbox tick as the landing signal, so
     *  the field under test is never also the signal that the window arrived. */
    async function replayThenTick(
      entry: TraceMutation,
      ...before: TraceMutation[]
    ) {
      const el = await mountBrowser({
        commands: loginTrace.commands,
        mutations: [
          loginTrace.loginDocument,
          ...before,
          entry,
          loginTrace.rememberChecked
        ]
      })
      await replayedPage(el)
      const doc = await replayAfter(el, () =>
        selectMutation(loginTrace.rememberChecked)
      )
      await waitUntil(
        () => input(doc, '#remember').checked,
        'the replay window to be applied'
      )
      return doc
    }

    // `attributeValue` is passed explicitly: the builder defaults it to a real
    // value, so omitting the key would write one rather than remove the attribute.
    const valueRemoval = () =>
      mutation({
        target: REF.username,
        attributeName: 'value',
        attributeValue: undefined
      })

    it('is the browser that couples a pristine field to its value attribute', () => {
      const pristine = document.createElement('input')
      pristine.setAttribute('value', STALE_USERNAME)
      expect(pristine.value).toBe(STALE_USERNAME)
      pristine.removeAttribute('value')
      expect(pristine.value).toBe('')

      // ...and that decouples it once the property has been assigned.
      const dirty = document.createElement('input')
      dirty.setAttribute('value', STALE_USERNAME)
      dirty.value = TYPED_USERNAME
      dirty.removeAttribute('value')
      expect(dirty.value).toBe(TYPED_USERNAME)
    })

    it('clears a field the capture never reported typing into', async () => {
      const doc = await replayThenTick(valueRemoval())

      // No property assignment has happened, so the replayed field is pristine
      // and the removal clears it on its own — no mirror needed.
      const username = input(doc, '#username')
      expect(username.getAttribute('value')).toBeNull()
      expect(username.value).toBe('')
    })

    it('keeps the text of a field the capture reported typing into', async () => {
      const doc = await replayThenTick(valueRemoval(), loginTrace.usernameTyped)

      // The captured field was dirty when the page removed the attribute, so it
      // kept showing the typed text. Clearing the property here — the obvious
      // reading of "a removal should clear the field" — would lose it.
      const username = input(doc, '#username')
      expect(username.getAttribute('value')).toBeNull()
      expect(username.value).toBe(TYPED_USERNAME)
    })
  })

  describe('command selection', () => {
    it('shows the page a navigating click produced, not the one it left', async () => {
      const el = await mountBrowser(loginTrace)
      await replayedPage(el)

      const doc = await replayAfter(el, () => selectCommand(loginTrace.submit))

      expect(doc.querySelector('#flash')).toBeTruthy()
      expect(doc.querySelector('form#login')).toBeNull()
    })

    it("follows the selected command's page in the address bar", async () => {
      const el = await mountBrowser(loginTrace)
      await replayedPage(el)
      await replayAfter(el, () => selectCommand(loginTrace.submit))
      // The re-render that repaints the address bar is requested at the END of
      // the replay, so awaiting one render can still read the previous page.
      await waitUntil(
        () => text(shadow(el, ADDRESS_BAR)) === SECURE_URL,
        'the address bar to follow the selection'
      )

      expect(text(shadow(el, ADDRESS_BAR))).toBe(SECURE_URL)
    })

    it('rebuilds the earlier page when an earlier command is selected again', async () => {
      const el = await mountBrowser(loginTrace)
      await replayedPage(el)
      await replayAfter(el, () => selectCommand(loginTrace.submit))

      const doc = await replayAfter(el, () =>
        selectCommand(loginTrace.openLogin)
      )

      expect(doc.querySelector('form#login')).toBeTruthy()
      // The field mutations belong to a later command, so the input is back to
      // the value the page was captured with.
      expect(input(doc, '#username').value).toBe(STALE_USERNAME)
    })

    it('falls back to the first capture for a command that ran before any DOM was captured', async () => {
      const el = await mountBrowser(preCaptureTrace)
      await replayedPage(el)
      await replayAfter(el, () => selectCommand(preCaptureTrace.waitForForm))

      const doc = await replayAfter(el, () =>
        selectCommand(preCaptureTrace.launchSession)
      )

      expect(doc.querySelector('form#login')).toBeTruthy()
    })

    it('replays the DOM window of a command captured at timestamp 0', async () => {
      // `CommandLog.timestamp` is required and 0 is reachable — the first command
      // of a normalized or standalone trace. Resolved for truthiness the player
      // is handed no window at all and keeps whatever page it already showed.
      const first = commandLog({
        command: 'url',
        args: [LOGIN_URL],
        startTime: 0,
        timestamp: 0
      })
      const el = await mountBrowser({
        commands: [first, loginTrace.readFlash],
        mutations: loginTrace.mutations
      })
      await replayedPage(el)

      const doc = await replayAfter(el, () => selectCommand(first))

      // `readFlash` starts after the secure-page anchor, so that anchor is where
      // this command's window ends — the login form the initial replay showed is
      // gone, which no stale page could produce.
      expect(doc.querySelector('#flash')).toBeTruthy()
      expect(doc.querySelector('form#login')).toBeNull()
    })

    it('replays a text change recorded as a character-data mutation', async () => {
      const el = await mountBrowser(loginTrace)
      await replayedPage(el)

      const doc = await replayAfter(el, () =>
        selectCommand(loginTrace.readFlash)
      )
      // The text arrives after the secure-page anchor, so the anchor landing is
      // not enough to read it.
      await waitUntil(
        () => doc.querySelector('#flash')?.textContent === FLASH_TEXT,
        'the flash text to replay'
      )

      expect(doc.querySelector('#flash')?.textContent).toBe(FLASH_TEXT)
    })
  })

  /**
   * A characterData record's target is the mutated Text NODE, which carries no
   * `data-wdio-ref` of its own, so the collector addresses it as its parent
   * element's ref plus the node's index among that parent's childNodes. These
   * cases pin both halves: that the addressed node is the one patched, and that
   * a mutation the address does not resolve leaves the parent alone rather than
   * writing over its children.
   */
  describe('text changes', () => {
    /** The class change closing every text stream — uniquely true once the whole
     *  walk has run, so a text change that never landed cannot read as an
     *  unfinished replay. */
    const wholeWindowApplied = (doc: Document) =>
      waitUntil(
        () => doc.querySelector('#flash')?.className === 'success dismissed',
        'the whole replay window to be applied'
      )

    const replayTextTrace = async (scenario: TextTrace) => {
      const el = await mountBrowser(scenario)
      await replayedPage(el)
      const doc = await replayAfter(el, () => selectCommand(scenario.readFlash))
      await wholeWindowApplied(doc)
      return doc
    }

    it('patches only the addressed text node of a mixed-content parent', async () => {
      const doc = await replayTextTrace(textNodeTrace)

      const notice = doc.querySelector('#notice')!
      // Text, element, text — the child list the capture recorded, still intact.
      expect(
        Array.from(notice.childNodes).map((node) => node.nodeName)
      ).toEqual(['#text', 'STRONG', '#text'])
      expect(notice.childNodes[0].textContent).toBe(NOTICE_LEAD)
      expect(notice.childNodes[2].textContent).toBe(NOTICE_TAIL_UPDATED)
      // The element child and its own text survive: a parent-level `textContent`
      // write would have deleted both.
      expect(doc.querySelector('#who')?.textContent).toBe(NOTICE_WHO)
    })

    it('replaces the text of a node the page rewrote through its parent', async () => {
      const doc = await replayTextTrace(textNodeTrace)

      // Exactly the new text: the removed Text node reaches the replay as a null
      // ref, and an entry it fails to drop leaves the old text alongside.
      expect(doc.querySelector('#flash')?.textContent).toBe(FLASH_TEXT)
    })

    it('falls back to the only text child when the captured index has shifted', async () => {
      const doc = await replayTextTrace(looseTextTrace)

      expect(doc.querySelector('#flash')?.textContent).toBe(FLASH_TEXT)
    })

    it('leaves the parent alone for a text mutation carrying no address', async () => {
      const doc = await replayTextTrace(looseTextTrace)

      // Nothing to patch, so nothing changes — the parent keeps its element
      // child and both of its text children.
      const notice = doc.querySelector('#notice')!
      expect(notice.childNodes[0].textContent).toBe(NOTICE_LEAD)
      expect(notice.childNodes[2].textContent).toBe(NOTICE_TAIL)
      expect(doc.querySelector('#who')?.textContent).toBe(NOTICE_WHO)
    })
  })

  // The fixture documents a DOM window per command in prose; `mutationForCommand`
  // is what actually decides them. Asserting the windows keeps those claims
  // honest — a fixture timestamp that stopped meaning what it says would
  // otherwise silently move which page every replay case above observes.
  describe('the DOM window a command resolves to', () => {
    const windowFor = (command: CommandLog, scenario: TraceScenario) =>
      mutationForCommand(command, scenario.commands, scenario.mutations)

    it('ends a command at the last mutation before the next one starts', () => {
      expect(windowFor(loginTrace.openLogin, loginTrace)).toBe(
        loginTrace.loginDocument
      )
    })

    it('gives the fill command the whole field batch that followed it', () => {
      expect(windowFor(loginTrace.typeUsername, loginTrace)).toBe(
        loginTrace.planSelected
      )
    })

    it('reaches past a navigating click to the page it produced', () => {
      expect(windowFor(loginTrace.submit, loginTrace)).toBe(
        loginTrace.securePageDocument
      )
    })

    it('leaves the last command unbounded', () => {
      expect(windowFor(loginTrace.readFlash, loginTrace)).toBe(
        loginTrace.flashText
      )
    })

    it('falls back to the first capture for a command that predates every mutation', () => {
      expect(windowFor(preCaptureTrace.launchSession, preCaptureTrace)).toBe(
        preCaptureTrace.mutations[0]
      )
    })
  })

  describe('added and removed nodes', () => {
    it('inserts an added node at its captured position', async () => {
      const el = await mountBrowser(validationTrace)
      await replayedPage(el)

      const doc = await replayAfter(el, () =>
        selectCommand(validationTrace.submitInvalid)
      )
      await waitUntil(
        () => doc.querySelector('#error') !== null,
        'the added node to replay'
      )

      const error = doc.querySelector('#error')
      expect(error).toBeTruthy()
      expect(error?.parentElement?.id).toBe('login')
      expect(error?.nextElementSibling?.id).toBe('submit')
    })

    it('removes a node the page dropped', async () => {
      const el = await mountBrowser(validationTrace)
      await replayedPage(el)

      const doc = await replayAfter(el, () =>
        selectCommand(validationTrace.submitInvalid)
      )
      // The captured page has the checkbox, so its absence is the removal.
      await waitUntil(
        () => doc.querySelector('#remember') === null,
        'the removed node to disappear from the replay'
      )

      expect(doc.querySelector('#remember')).toBeNull()
      expect(doc.querySelectorAll('input')).toHaveLength(4)
    })
  })

  describe('screenshot fallback for a trace without DOM', () => {
    it("shows the selected command's own screenshot", async () => {
      const el = await mountBrowser(domlessTrace)
      selectCommand(domlessTrace.navigate)
      await settle(el)

      expect(shadow(el, SCREENSHOT)?.getAttribute('src')).toBe(
        `data:image/png;base64,${LOGIN_SHOT}`
      )
    })

    it("falls back to the preceding command's frame for a command that captured none", async () => {
      const el = await mountBrowser(domlessTrace)
      selectCommand(domlessTrace.assertFlash)
      await settle(el)

      expect(shadow(el, SCREENSHOT)?.getAttribute('src')).toBe(
        `data:image/png;base64,${SECURE_SHOT}`
      )
    })

    it('shows the latest captured frame before any command is selected', async () => {
      const el = await mountBrowser(domlessTrace)
      await settle(el)

      expect(shadow(el, SCREENSHOT)?.getAttribute('src')).toBe(
        `data:image/png;base64,${SECURE_SHOT}`
      )
    })

    it('resolves the address bar from the last navigation command', async () => {
      const el = await mountBrowser(domlessTrace)
      selectCommand(domlessTrace.clickSubmit)
      await settle(el)

      expect(text(shadow(el, ADDRESS_BAR))).toBe(LOGIN_URL)
    })

    it('renders the placeholder when neither DOM nor screenshot was captured', async () => {
      const el = await mountBrowser()
      await settle(el)

      expect(shadowAll(el, PLACEHOLDER)).toHaveLength(1)
      expect(shadowAll(el, SCREENSHOT)).toHaveLength(0)
      expect(el.iframe).toBeFalsy()
    })

    it('renders the placeholder for commands that captured no frames', async () => {
      const el = await mountBrowser({ commands: loginTrace.commands })
      selectCommand(loginTrace.submit)
      await settle(el)

      expect(shadowAll(el, PLACEHOLDER)).toHaveLength(1)
      expect(shadowAll(el, SCREENSHOT)).toHaveLength(0)
    })
  })

  describe('the skeleton over the page', () => {
    const skeleton = (el: Browser) =>
      shadow(el, `${PLACEHOLDER}[layout="page"]`)!
    const handedOver = (el: Browser) => skeleton(el).hasAttribute('done')

    it('waits for a page, then hands over to the one replayed', async () => {
      const el = await mountBrowser({ mutations: loginTrace.mutations })
      expect(handedOver(el)).toBe(false)

      await browser.waitUntil(() => handedOver(el))
      expect(replayDoc(el)!.body.children.length).toBeGreaterThan(0)
    })

    it('hands over to a screenshot once it is loaded', async () => {
      const el = await mountBrowser(domlessTrace)

      await browser.waitUntil(() => handedOver(el))
      expect(shadow<HTMLImageElement>(el, SCREENSHOT)!.complete).toBe(true)
    })

    it('hands over to the screenshot of a page whose styles are still on their way', async () => {
      const [loaded] = loginTrace.mutations
      const page = loaded!.addedNodes[0] as SimplifiedVNode
      const styled = {
        ...page,
        props: {
          ...page.props,
          children: [
            { type: 'link', props: { rel: 'stylesheet', href: '/no.css' } },
            // One the site switched off never loads, so it holds nothing up.
            {
              type: 'link',
              props: { rel: 'stylesheet', href: '/off.css', disabled: true }
            },
            page.props.children
          ].flat()
        }
      } as SimplifiedVNode
      const el = await mountBrowser({
        mutations: [{ ...loaded!, addedNodes: [styled] }],
        commands: [{ ...loginTrace.commands[0]!, screenshot: LOGIN_SHOT }]
      })
      selectCommand(el.commands![0]!)
      const standIn = () => shadow<HTMLImageElement>(el, '.stand-in')
      // Selecting draws the page anew, so every link in the frame has to wait.
      const { HTMLLinkElement: Link } = el.iframe!
        .contentWindow as unknown as typeof globalThis
      const sheet = Object.getOwnPropertyDescriptor(Link.prototype, 'sheet')!
      Object.defineProperty(Link.prototype, 'sheet', {
        ...sheet,
        get: () => null
      })

      await browser.waitUntil(() => handedOver(el))
      expect(standIn()?.complete).toBe(true)

      Object.defineProperty(Link.prototype, 'sheet', sheet)
      const arrived = performance.now()
      await browser.waitUntil(() => !standIn())
      expect(performance.now() - arrived).toBeLessThan(2000)
      expect(handedOver(el)).toBe(true)
    })

    it('goes on waiting in a live run that has shown nothing yet', async () => {
      const el = await mountBrowser({ commands: loginTrace.commands })
      await settle(el)

      expect(handedOver(el)).toBe(false)
    })

    it('says so when a trace holds no picture at all', async () => {
      const el = await mountBrowser({
        commands: loginTrace.commands,
        archive: playerArchive({})
      })
      await settle(el)

      expect(shadow(el, PLACEHOLDER)?.getAttribute('heading')).toBe(
        'No picture of this page'
      )
      expect(skeleton(el)).toBeFalsy()
    })

    it('leaves the page to a holder that keeps its own picture over it', async () => {
      const el = await mountBrowser({ mutations: loginTrace.mutations })
      el.covered = true
      await settle(el)

      expect(getComputedStyle(skeleton(el)).display).toBe('none')
    })
  })

  describe("a player trace's frames, read from its zip", () => {
    /** The DOM-less trace as the reader builds it: no screenshot on any row, its images as zip entries. */
    const playerInputs = (): Inputs => ({
      commands: domlessTrace.commands.map((command) => ({
        ...command,
        screenshot: undefined
      })),
      frames: [
        {
          timestamp: domlessTrace.navigate.timestamp,
          entry: 'resources/login'
        },
        {
          timestamp: domlessTrace.clickSubmit.timestamp,
          entry: 'resources/secure'
        }
      ],
      archive: playerArchive({
        'resources/login': LOGIN_SHOT,
        'resources/secure': SECURE_SHOT
      })
    })

    const shownImage = (el: Browser) =>
      waitFor(() => {
        const img = shadow<HTMLImageElement>(el, SCREENSHOT)
        return img?.complete && img.naturalWidth > 0 ? img : null
      }, 'the frame image to load')

    it("shows the selected row's frame as an object URL", async () => {
      const inputs = playerInputs()
      const el = await mountBrowser(inputs)
      selectCommand(inputs.commands![0]!)

      const img = await shownImage(el)

      expect(img.src).toMatch(/^blob:/)
      expect(img.src).toBe(inputs.archive!.entries.cachedUrl('resources/login'))
    })

    it('shows the frame before a row that captured none', async () => {
      const inputs = playerInputs()
      const el = await mountBrowser(inputs)
      selectCommand(inputs.commands![2]!)

      await waitFor(
        () =>
          shadow<HTMLImageElement>(el, SCREENSHOT)?.src ===
          inputs.archive!.entries.cachedUrl('resources/secure'),
        "the preceding row's frame"
      )
    })
  })

  describe('element overlay', () => {
    /**
     * The accessible name the overlay hands the A11y tab per box, collected by
     * hovering every box in turn — the only way out of the component, and the
     * same value a click carries.
     */
    async function overlayNames(
      el: Browser
    ): Promise<Record<string, string | undefined>> {
      const names: Record<string, string | undefined> = {}
      const listener = (event: Event) => {
        const detail = (
          event as CustomEvent<{ selector: string; label?: string } | null>
        ).detail
        if (detail) {
          names[detail.selector] = detail.label
        }
      }
      window.addEventListener('a11y-reveal', listener)
      try {
        for (const box of boxesIn(el, OVERLAY_BOX)) {
          box.dispatchEvent(new MouseEvent('mouseenter'))
        }
      } finally {
        window.removeEventListener('a11y-reveal', listener)
      }
      return names
    }

    /**
     * The a11y tree keys its rows on the accessible name, so every box carries
     * one — approximated from `aria-label`, else the visible text, else the
     * placeholder. The captured page holds one element per branch, which is what
     * stops this passing with the whole fallback deleted (it would then name
     * every box `''`).
     */
    it('tries a selector it is sent, again after another was typed', async () => {
      const el = await mountBrowser(overlayLabelTrace)
      await replayedPage(el)
      const send = async () => {
        window.dispatchEvent(
          new CustomEvent(TRY_SELECTOR_EVENT, { detail: '#submit' })
        )
        await settle(el)
        const bar = shadow<DevtoolsSelectorTester>(el, SELECTOR_BAR)!
        await settle(bar)
        return bar
      }

      const bar = await send()
      expect(text(shadow(bar, 'output'))).toBe('1 match')
      bar.selector = '#gone'
      await settle(bar)

      expect((await send()).selector).toBe('#submit')
      expect(text(shadow(bar, 'output'))).toBe('1 match')
    })

    it('scrolls to a match on the page of the step selected with it', async () => {
      const el = await mountBrowser(tallPageTrace)
      await replayedPage(el)

      await replayAfter(el, () => {
        selectCommand(tallPageTrace.submit)
        window.dispatchEvent(
          new CustomEvent(TRY_SELECTOR_EVENT, { detail: '#submit' })
        )
      })

      await waitUntil(() => {
        const doc = replayDoc(el)
        const box = doc?.querySelector('#submit')?.getBoundingClientRect()
        const height = doc?.defaultView?.innerHeight ?? 0
        return box !== undefined && box.top > 0 && box.bottom <= height
      }, 'the match to be scrolled into view')
    })

    it('takes the focus when the bar is opened, not when it is mounted again, and gives it back', async () => {
      const el = await mountBrowser(overlayLabelTrace)
      await replayedPage(el)
      const tool = shadow<HTMLButtonElement>(el, '.page-tool')!
      const bar = () => shadow<DevtoolsSelectorTester>(el, SELECTOR_BAR)
      tool.click()
      await waitUntil(
        () => el.shadowRoot?.activeElement === bar(),
        'the opened bar to take the focus'
      )

      const outside = document.body.appendChild(document.createElement('input'))
      outside.focus()
      recordingArrives()
      await waitUntil(() => !bar(), 'the recording to replace the page')
      selectCommand(overlayLabelTrace.commands[1])
      await waitUntil(() => Boolean(bar()), 'the bar to come back')
      await settle(bar()!)
      expect(document.activeElement).toBe(outside)
      outside.remove()

      shadow<HTMLInputElement>(bar()!, 'input')!.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          composed: true
        })
      )
      await waitUntil(
        () => el.shadowRoot?.activeElement === tool,
        'its tool button to have the focus again'
      )
    })

    it("names each box by the element's accessible name", async () => {
      const el = await mountBrowser(overlayLabelTrace)
      await replayedPage(el)

      shadow(el, OVERLAY_TOGGLE)?.click()

      expect(await overlayNames(el)).toEqual({
        '#username': USERNAME_PLACEHOLDER,
        '#submit': LOGIN_LABEL,
        '#cancel': CANCEL_ARIA_LABEL,
        '#password': UNNAMED_LABEL
      })
    })

    it("prefers an element's aria-label over the text it displays", async () => {
      const el = await mountBrowser(overlayLabelTrace)
      const doc = await replayedPage(el)

      shadow(el, OVERLAY_TOGGLE)?.click()

      // The element really does display text, so the aria-label winning is
      // precedence rather than there being nothing else to read...
      expect(doc.querySelector('#cancel')?.textContent).toBe(CANCEL_TEXT)
      expect((await overlayNames(el))['#cancel']).toBe(CANCEL_ARIA_LABEL)
      // ...and the captured attribute is padded, so the name is trimmed too.
      expect(doc.querySelector('#cancel')?.getAttribute('aria-label')).not.toBe(
        CANCEL_ARIA_LABEL
      )
    })

    it('boxes only the command locators that resolve on the replayed page', async () => {
      const el = await mountBrowser(loginTrace)
      await replayedPage(el)

      shadow(el, OVERLAY_TOGGLE)?.click()

      // `#flash` is on the secure page and the url command's argument is no
      // locator at all, so neither draws a box.
      expect(boxesIn(el, OVERLAY_BOX).map((box) => text(box))).toEqual([
        '#username',
        '#submit'
      ])
    })

    it('says so when nothing the test used is on the page', async () => {
      const el = await mountBrowser({
        ...loginTrace,
        commands: [commandLog({ command: 'getTitle', args: [] })]
      })
      await replayedPage(el)
      const note = () => text(shadow(el, '.page-tools output'))
      expect(note()).toBe('')

      shadow(el, OVERLAY_TOGGLE)?.click()
      await settle(el)

      expect(note()).toBe('The test used nothing that is on this page')
    })

    it('picks from the page in one click, on the button that says Pick', async () => {
      const el = await mountBrowser(loginTrace)
      const doc = await replayedPage(el)
      const tool = shadow<HTMLButtonElement>(el, '.page-tool.pick')!
      expect(text(tool)).toBe('Pick')

      tool.click()
      await waitUntil(
        () => tool.getAttribute('aria-pressed') === 'true',
        'picking to start'
      )
      const target = doc.querySelector('#username')!
      const { x, y } = target.getBoundingClientRect()
      target.dispatchEvent(
        new MouseEvent('click', {
          bubbles: true,
          cancelable: true,
          clientX: x + 2,
          clientY: y + 2
        })
      )
      await waitUntil(
        () => tool.getAttribute('aria-pressed') === 'false',
        'picking to end'
      )

      const bar = shadow<DevtoolsSelectorTester>(el, SELECTOR_BAR)!
      expect(bar.selector).toBe('#username')
    })

    it('clears the boxes when the overlay is switched off again', async () => {
      const el = await mountBrowser(loginTrace)
      await replayedPage(el)
      const toggle = shadow(el, OVERLAY_TOGGLE)

      toggle?.click()
      toggle?.click()

      expect(boxesIn(el, OVERLAY_BOX)).toHaveLength(0)
    })

    it('asks the A11y tab to reveal the locator of the box clicked', async () => {
      const el = await mountBrowser(loginTrace)
      await replayedPage(el)
      shadow(el, OVERLAY_TOGGLE)?.click()

      const opened = new Promise<string | undefined>((resolve) => {
        window.addEventListener(
          'open-dock-tab',
          (event) =>
            resolve((event as CustomEvent<{ label?: string }>).detail?.label),
          { once: true }
        )
      })
      const revealed = new Promise<unknown>((resolve) => {
        window.addEventListener(
          'a11y-reveal',
          (event) => resolve((event as CustomEvent<unknown>).detail),
          { once: true }
        )
      })
      boxesIn(el, OVERLAY_BOX)[0].click()

      expect(await opened).toBe('A11y')
      expect(await revealed).toEqual({
        selector: '#username',
        // The accessible name that goes with it — the field's placeholder, since
        // an input carries no text of its own.
        label: USERNAME_PLACEHOLDER,
        pin: true
      })
    })

    it('offers no overlay toggle for a trace without DOM', async () => {
      const el = await mountBrowser(domlessTrace)
      await settle(el)

      expect(shadowAll(el, OVERLAY_TOGGLE)).toHaveLength(0)
    })
  })

  describe('highlighting', () => {
    it('outlines the element of the mutation being hovered', async () => {
      const el = await mountBrowser(loginTrace)
      await replayedPage(el)

      hoverMutation(loginTrace.usernameTyped)

      expect(boxesIn(el, HIGHLIGHT_BOX)).toHaveLength(1)
    })

    it('drops the outline when the hover ends', async () => {
      const el = await mountBrowser(loginTrace)
      await replayedPage(el)

      hoverMutation(loginTrace.usernameTyped)
      hoverMutation(null)

      expect(boxesIn(el, HIGHLIGHT_BOX)).toHaveLength(0)
    })

    it('outlines the element an a11y row points at', async () => {
      const el = await mountBrowser(loginTrace)
      await replayedPage(el)

      revealFromA11y('#submit')

      expect(boxesIn(el, HIGHLIGHT_BOX)).toHaveLength(1)
    })

    it('outlines the element an a11y xpath locator points at', async () => {
      const el = await mountBrowser(loginTrace)
      const doc = await replayedPage(el)

      // Only document.evaluate resolves it, which is why this case needs a real
      // browser — and its uniqueness here is the property the capture's same-tag
      // DOM count stands in for.
      expect(matchCount(doc, LOGIN_XPATH)).toBe(1)

      revealFromA11y(LOGIN_XPATH)

      expect(boxesIn(el, HIGHLIGHT_BOX)).toHaveLength(1)
    })

    it('outlines the element a legacy text locator points at', async () => {
      const el = await mountBrowser(loginTrace)
      await replayedPage(el)

      // Traces recorded before the capture emitted XPath carry this syntax, and
      // a hand-written WDIO test still uses it, so the resolver keeps it.
      revealFromA11y(`button*=${LOGIN_LABEL}`)

      expect(boxesIn(el, HIGHLIGHT_BOX)).toHaveLength(1)
    })

    it('outlines nothing for an a11y locator absent from the replayed page', async () => {
      const el = await mountBrowser(loginTrace)
      await replayedPage(el)

      // Both syntaxes resolve on this page for text it does carry (above), so
      // this is about the text being absent rather than unparseable.
      revealFromA11y('button*=Log out')
      expect(boxesIn(el, HIGHLIGHT_BOX)).toHaveLength(0)

      revealFromA11y('//button[contains(., "Log out")]')
      expect(boxesIn(el, HIGHLIGHT_BOX)).toHaveLength(0)
    })
  })

  describe('screencast view', () => {
    const withRecording = () =>
      mountBrowser({
        commands: loginTrace.commands,
        mutations: loginTrace.mutations,
        metadataBySession: recordedSessionMetadata
      })

    it("plays an arriving recording and shows that session's page URL", async () => {
      const el = await withRecording()
      await replayedPage(el)

      recordingArrives()
      await settle(el)

      expect(shadow(el, SCREENCAST)?.getAttribute('src')).toBe(
        `/api/video/${VIDEO_SESSION_ID}`
      )
      expect(text(shadow(el, ADDRESS_BAR))).toBe(SECURE_URL)
      expect(texts(el, VIEW_BUTTON)).toEqual(['Snapshot', 'Screencast'])
    })

    it('returns to the DOM replay when Snapshot is selected', async () => {
      const el = await withRecording()
      await replayedPage(el)
      recordingArrives()
      await settle(el)

      shadowAll(el, VIEW_BUTTON)[0].click()
      await settle(el)

      expect(shadowAll(el, SCREENCAST)).toHaveLength(0)
      expect(el.iframe).toBeTruthy()
      expect(text(shadow(el, ADDRESS_BAR))).toBe(LOGIN_URL)
    })

    it('stays on the page in a run of several browsers, as a recording may be of another one', async () => {
      const el = await withRecording()
      el.several = true
      await replayedPage(el)
      recordingArrives()
      await settle(el)

      expect(shadowAll(el, SCREENCAST)).toHaveLength(0)
      expect(texts(el, VIEW_BUTTON)).toEqual(['Snapshot', 'Screencast'])
    })

    it('goes back to the live page when the run goes on after a recording', async () => {
      const el = await withRecording()
      await replayedPage(el)
      recordingArrives()
      await settle(el)
      expect(shadowAll(el, SCREENCAST)).toHaveLength(1)

      el.commands = [...el.commands!, commandLog({ command: 'url' })]
      el.requestUpdate()
      await settle(el)

      expect(shadowAll(el, SCREENCAST)).toHaveLength(0)
    })

    it('keeps a recording the viewer chose while the run goes on', async () => {
      const el = await withRecording()
      await replayedPage(el)
      recordingArrives()
      await settle(el)
      shadowAll(el, VIEW_BUTTON)[1].click()

      el.commands = [...el.commands!, commandLog({ command: 'url' })]
      el.requestUpdate()
      await settle(el)

      expect(shadowAll(el, SCREENCAST)).toHaveLength(1)
    })

    it('shows the page to pick from when a recording is on screen', async () => {
      const el = await withRecording()
      await replayedPage(el)
      recordingArrives()
      await settle(el)
      const tool = shadow<HTMLButtonElement>(el, '.page-tool.pick')!

      tool.click()

      await waitUntil(
        () => tool.getAttribute('aria-pressed') === 'true',
        'picking to start'
      )
      expect(shadowAll(el, SCREENCAST)).toHaveLength(0)
    })

    it('offers no view toggle before a recording arrives', async () => {
      const el = await mountBrowser(loginTrace)
      await settle(el)

      expect(shadowAll(el, VIEW_BUTTON)).toHaveLength(0)
    })

    it('offers one picker option per recording it holds', async () => {
      const el = await withRecording()
      await replayedPage(el)

      recordingArrives()
      recordingArrives()
      await settle(el)

      expect(shadowAll(el, RECORDING_OPTION)).toHaveLength(2)
    })

    it('keeps the selector that was typed while the recording is looked at', async () => {
      const el = await mountBrowser({
        ...loginTrace,
        recordings: [{ sessionId: VIDEO_SESSION_ID, ...RECORDING }]
      })
      await replayedPage(el)
      shadow<HTMLButtonElement>(el, '.page-tool')!.click()
      await settle(el)
      const bar = () => shadow<DevtoolsSelectorTester>(el, SELECTOR_BAR)!
      const input = shadow<HTMLInputElement>(bar(), 'input')!
      input.value = '#username'
      input.dispatchEvent(new Event('input'))
      await settle(el)

      shadowAll(el, VIEW_BUTTON)[1].click()
      await settle(el)
      expect(bar()).toBe(null)
      shadowAll(el, VIEW_BUTTON)[0].click()
      await settle(el)
      expect(bar().selector).toBe('#username')
    })

    // Regression: the player kept them itself, so closing it lost the run's recordings, and a rerun added to the last run's.
    it('offers the recordings a player mounted later finds, on the page first', async () => {
      const el = await mountBrowser({
        ...loginTrace,
        recordings: [{ sessionId: VIDEO_SESSION_ID, ...RECORDING }]
      })
      await replayedPage(el)
      expect(shadowAll(el, SCREENCAST)).toHaveLength(0)

      shadowAll(el, VIEW_BUTTON)[1].click()
      await settle(el)
      expect(shadow(el, SCREENCAST)?.getAttribute('src')).toBe(
        `/api/video/${VIDEO_SESSION_ID}`
      )
    })

    it("leaves the last run's recording when a run starts", async () => {
      const el = await withRecording()
      await replayedPage(el)
      recordingArrives()
      await settle(el)

      el.recordings = []
      await settle(el)
      expect(shadowAll(el, SCREENCAST)).toHaveLength(0)
      expect(shadowAll(el, VIEW_BUTTON)).toHaveLength(0)
    })

    it("shows a step of the run before by its own picture, not by this run's page", async () => {
      const el = await mountBrowser(loginTrace)
      await replayedPage(el)
      selectCommand(commandLog({ timestamp: 5, screenshot: LOGIN_SHOT }))
      await waitFor(
        () => shadow(el, '.screenshot-overlay img'),
        'the picture of the step'
      )
      expect(el.iframe).toBeFalsy()
      expect(shadow(el, ADDRESS_BAR)?.textContent).not.toContain('http')
    })

    // Regression: one without a picture of its own was shown over the new run's last page.
    it('shows no page for a step of the run before that has no picture', async () => {
      const el = await mountBrowser(loginTrace)
      await replayedPage(el)
      selectCommand(commandLog({ timestamp: 5, screenshot: undefined }))
      await waitFor(() => !el.iframe, 'the page of this run to go')
      expect(shadowAll(el, '.screenshot-overlay img')).toHaveLength(0)
    })
  })

  /**
   * The replay iframe is laid out at the CAPTURED viewport and scaled to fit the
   * pane, so the page inside sees the width it was recorded at — its breakpoints
   * and media queries resolve the way they did during the run — however small the
   * panel is. Every other case in this spec reads the replayed DOM only, so the
   * whole sizing pass could be deleted and they would all still pass.
   */
  describe('viewport sizing', () => {
    /** The in-flow box that gives the absolutely-positioned, scaled iframe a
     *  footprint for the wrapper to centre. */
    const SIZER = '.iframe-sizer'

    /** Host padding the sizing subtracts, measured off the element rather than
     *  assumed from the stylesheet's rem value. */
    function hostPadding(el: Browser): { x: number; y: number } {
      const style = getComputedStyle(el)
      return {
        x: parseFloat(style.paddingLeft) + parseFloat(style.paddingRight),
        y: parseFloat(style.paddingTop) + parseFloat(style.paddingBottom)
      }
    }

    const headerHeight = (el: Browser) =>
      shadow(el, 'header')!.getBoundingClientRect().height

    /** The scale the player put on the iframe, read off the COMPUTED transform —
     *  so an equivalent spelling still passes and a wrong factor still fails. */
    const scaleOf = (iframe: HTMLIFrameElement) =>
      new DOMMatrixReadOnly(getComputedStyle(iframe).transform).a

    function frame(el: Browser): HTMLIFrameElement {
      if (!el.iframe) {
        throw new Error('the player rendered no replay iframe')
      }
      return el.iframe
    }

    /**
     * Sizes the pane the player sits in and waits for the re-scale. The transform
     * is cleared first so the wait is for the player writing it again, not for a
     * value this test hopes to read — the geometry itself is never predicted here.
     */
    async function resizePane(
      el: Browser,
      width: number,
      height: number
    ): Promise<HTMLIFrameElement> {
      const host = el.parentElement
      if (!host) {
        throw new Error('the mounted player has no pane to size')
      }
      const iframe = frame(el)
      iframe.style.transform = ''
      host.style.width = `${width}px`
      host.style.height = `${height}px`
      window.dispatchEvent(new Event('resize'))
      await waitUntil(
        () => iframe.style.transform !== '',
        'the iframe to be re-scaled to the pane'
      )
      return iframe
    }

    /** Pane leaving `usable` px of width and height for the replay, on top of
     *  the host padding and browser chrome the player subtracts. */
    const paneFor = (el: Browser, usable: { w: number; h: number }) =>
      [
        hostPadding(el).x + usable.w,
        hostPadding(el).y + headerHeight(el) + usable.h
      ] as const

    it('lays the replay out at the captured viewport, scaled into the pane', async () => {
      const el = await mountBrowser(loginTrace)
      await replayedPage(el)

      // 640 usable px for a 1280px capture — half — with height to spare, so the
      // width is what constrains the fit.
      const iframe = await resizePane(el, ...paneFor(el, { w: 640, h: 600 }))

      // The page is laid out at the size it was recorded at...
      expect(iframe.style.width).toBe(`${CAPTURED_VIEWPORT.width}px`)
      expect(iframe.style.height).toBe(`${CAPTURED_VIEWPORT.height}px`)
      // ...and drawn at half of it, filling the width it was given.
      expect(scaleOf(iframe)).toBeCloseTo(0.5, 5)
      const box = iframe.getBoundingClientRect()
      expect(box.width).toBeCloseTo(640, 1)
      expect(box.height).toBeCloseTo(400, 1)
    })

    it('shrinks the replay to the pane height when that is what constrains it', async () => {
      const el = await mountBrowser({
        ...loginTrace,
        metadata: metadataForViewport(640, 480)
      })
      await replayedPage(el)

      // All 640 px of the capture's width available, but a quarter of its height.
      const iframe = await resizePane(el, ...paneFor(el, { w: 640, h: 120 }))

      expect(iframe.style.width).toBe('640px')
      expect(iframe.style.height).toBe('480px')
      expect(scaleOf(iframe)).toBeCloseTo(0.25, 5)
      // Fits the height exactly and leaves width to spare — a fit taken from the
      // width alone would draw it 640×480 and overflow the pane by 360px.
      const box = iframe.getBoundingClientRect()
      expect(box.height).toBeCloseTo(120, 1)
      expect(box.width).toBeCloseTo(160, 1)
    })

    it('magnifies a capture smaller than the pane rather than boxing it in', async () => {
      const el = await mountBrowser({
        ...loginTrace,
        metadata: metadataForViewport(320, 240)
      })
      await replayedPage(el)

      // Twice the capture's width fits, two and a half times its height.
      const iframe = await resizePane(el, ...paneFor(el, { w: 640, h: 600 }))

      expect(scaleOf(iframe)).toBeCloseTo(2, 5)
      expect(iframe.getBoundingClientRect().width).toBeCloseTo(640, 1)
    })

    it('gives the scaled iframe a footprint of its own drawn size', async () => {
      const el = await mountBrowser(loginTrace)
      await replayedPage(el)

      const iframe = await resizePane(el, ...paneFor(el, { w: 640, h: 600 }))

      // A transform leaves layout alone and the iframe is absolutely positioned,
      // so its own footprint is zero: without the sizer taking the scaled size
      // the wrapper has nothing to centre and a gutter opens beside the page.
      const box = iframe.getBoundingClientRect()
      const sizer = shadow(el, SIZER)!.getBoundingClientRect()
      expect(sizer.width).toBeCloseTo(box.width, 1)
      expect(sizer.height).toBeCloseTo(box.height, 1)
      // And the scaled box starts at the sizer's corner rather than shrinking
      // towards its middle.
      expect(box.left).toBeCloseTo(sizer.left, 1)
      expect(box.top).toBeCloseTo(sizer.top, 1)
    })

    it('falls back to a 1280×800 layout when the metadata carries no viewport', async () => {
      const el = await mountBrowser({
        commands: loginTrace.commands,
        mutations: loginTrace.mutations,
        metadata: viewportlessMetadata
      })
      await replayedPage(el)

      const iframe = await resizePane(el, ...paneFor(el, { w: 640, h: 600 }))

      // The player's own default — nothing in this mount carries a size.
      expect(iframe.style.width).toBe('1280px')
      expect(iframe.style.height).toBe('800px')
      expect(scaleOf(iframe)).toBeCloseTo(0.5, 5)
    })

    /**
     * The screenshot branch — every DOM-less trace, so every native mobile one —
     * is fitted by CSS rather than by the sizing pass above, and it was bounded
     * on the width alone. A portrait capture was scaled up to the pane's width,
     * overflowed its height, and the overflow:hidden wrapper clipped the rest: a
     * 1206x2622 phone screen showed 17% of itself at 5.9x in a 1240x457 pane.
     */
    describe('fitting a capture with no DOM to replay', () => {
      /** Sizes the pane and waits for the capture to take a box inside it. No
       *  transform to wait on here — the fit is the stylesheet's, not the
       *  player's — so the wait is for the image to have laid out. */
      async function resizeScreenshotPane(
        el: Browser,
        width: number,
        height: number
      ): Promise<HTMLImageElement> {
        const host = el.parentElement
        if (!host) {
          throw new Error('the mounted player has no pane to size')
        }
        host.style.width = `${width}px`
        host.style.height = `${height}px`
        const img = shadow<HTMLImageElement>(el, SCREENSHOT)
        if (!img) {
          throw new Error('the player rendered no screenshot')
        }
        await waitUntil(
          () => img.complete && img.getBoundingClientRect().height > 0,
          'the capture to be laid out in the pane'
        )
        return img
      }

      /** The pane the capture is fitted into, and the box that clips it. */
      const clipRect = (el: Browser) =>
        shadow(el, SCREENSHOT_PANE)!.getBoundingClientRect()

      it('holds a portrait capture inside both axes of the pane', async () => {
        const el = await mountBrowser(portraitTrace)
        await settle(el)

        const img = await resizeScreenshotPane(
          el,
          ...paneFor(el, { w: 400, h: 200 })
        )

        // Read against the pane rather than the numbers above, which the
        // player's own chrome and padding eat into. On the width alone this
        // 120x260 capture took the full pane width and more than four times its
        // height, and everything past the fold was cut off.
        const pane = clipRect(el)
        const box = img.getBoundingClientRect()
        expect(box.height).toBeLessThanOrEqual(pane.height + 1)
        expect(box.width).toBeLessThanOrEqual(pane.width + 1)
        expect(box.height).toBeCloseTo(pane.height, 0)
        // The painted rect has no DOM box of its own to measure; `contain` is
        // what letterboxes the capture inside the box asserted above, at its own
        // shape, rather than cropping it to fill.
        expect(getComputedStyle(img).objectFit).toBe('contain')
      })

      /**
       * A native capture has no browser window and no url, so the desktop
       * chrome describes nothing and a landscape frame left the phone as a
       * narrow strip: measured on a 1170x2532 capture, the image used 162px of
       * a 388px frame and ~60% was backdrop.
       */
      describe('a capture the trace says came off a device', () => {
        const DEVICE_CHROME = 'header.device-chrome'
        const DEVICE_LABEL = '.device-label'
        const FRAME_DOT = '.frame-dot'
        /** The address bar's own icon — `header .truncate` also matches the
         *  device label, so it cannot tell the two chromes apart. */
        const URL_AFFORDANCE = 'header icon-mdi-world, header icon-mdi-lock'

        const framed = () =>
          mountBrowser({ ...portraitTrace, metadata: deviceMetadata })

        it('names the device instead of drawing window furniture', async () => {
          const el = await framed()
          await settle(el)

          expect(text(shadow(el, DEVICE_LABEL))).toBe('iPhone 17 (ios 18.1)')
          // The furniture that does not apply: no traffic lights, and no url
          // affordance, which could only have read `unknown`.
          expect(shadowAll(el, FRAME_DOT)).toHaveLength(0)
          expect(shadowAll(el, URL_AFFORDANCE)).toHaveLength(0)
        })

        it('keeps the view toggle reachable', async () => {
          // Losing the slot would strand the Snapshot/Screencast switch, which
          // only appears once a recording has arrived.
          const el = await framed()
          recordingArrives()
          await settle(el)

          expect(texts(el, VIEW_BUTTON)).toEqual(['Snapshot', 'Screencast'])
          expect(
            shadow(el, DEVICE_CHROME)?.querySelector('.view-toggle')
          ).toBeTruthy()
        })

        it('shapes the frame to the capture, not to the pane', async () => {
          const el = await framed()
          await settle(el)
          await resizeScreenshotPane(el, ...paneFor(el, { w: 400, h: 300 }))
          const section = shadow(el, 'section')!
          await waitUntil(
            () => section.style.width !== '',
            'the frame to be sized to the capture'
          )

          // Measured, not derived: the wrapper's own rect IS the box the
          // capture gets, so this holds whatever the frame spends on padding,
          // border and header. Deriving it from padding alone missed the 2px
          // border and let the image letterbox by 4px per axis.
          const captureBox = shadow(
            el,
            '.iframe-wrapper'
          )!.getBoundingClientRect()
          expect(captureBox.width / captureBox.height).toBeCloseTo(
            PORTRAIT_CAPTURE.width / PORTRAIT_CAPTURE.height,
            2
          )
          // ...and the frame is the shape of that box plus its furniture, not
          // the 400px-wide pane it used to span.
          expect(
            shadow(el, '.phone')!.getBoundingClientRect().width
          ).toBeLessThan(300)
        })

        it('hands the screencast back its own sizing when the mode flips', async () => {
          const el = await framed()
          recordingArrives()
          await settle(el)
          const section = shadow(el, 'section')!

          // Leave a device-sizing frame in flight, then switch modes before it
          // runs: `updated()` re-sizes on every flip and the video branch is
          // synchronous, so an unguarded callback lands after it.
          window.dispatchEvent(new Event('resize'))
          shadowAll<HTMLButtonElement>(el, VIEW_BUTTON)[1].click()
          await settle(el)
          await new Promise((resolve) => requestAnimationFrame(resolve))

          expect(section.style.width).toBe('100%')
          expect(section.style.height).toBe('100%')
        })

        it('re-fits when its box changes with no event announcing it', async () => {
          // The dock divider, the sidebar collapsing and browser zoom all move
          // this box and fire neither `resize` nor `window-drag`. Nothing is
          // dispatched here on purpose: a ResizeObserver on its own box is what
          // makes those cases work.
          const el = await framed()
          await settle(el)
          const section = shadow(el, 'section')!
          await resizeScreenshotPane(el, ...paneFor(el, { w: 400, h: 300 }))
          await waitUntil(
            () => section.style.height !== '',
            'the frame to be sized to the capture'
          )
          const before = section.getBoundingClientRect().height

          const host = el.parentElement!
          host.style.height = `${parseFloat(host.style.height) + 200}px`
          await waitUntil(
            () => section.getBoundingClientRect().height !== before,
            'the frame to follow its own box'
          )

          expect(section.getBoundingClientRect().height).toBeGreaterThan(before)
        })

        const onPhone = {
          ...deviceMetadata,
          url: LOGIN_URL,
          viewport: { ...deviceMetadata.viewport!, height: 714 }
        }

        it('draws a page in the phone it was on, with its browser around it', async () => {
          const el = await mountBrowser({ ...loginTrace, metadata: onPhone })
          await replayedPage(el)
          await resizePane(el, 500, 700)

          expect(text(shadow(el, DEVICE_LABEL))).toBe('iPhone 17 (ios 18.1)')
          expect(shadowAll(el, FRAME_DOT)).toHaveLength(0)
          expect(shadowAll(el, '.phone.ios .camera.island')).toHaveLength(1)
          expect(text(shadow(el, '.phone-bar.bottom .address'))).toBe(
            'the-internet.herokuapp.com'
          )
          expect(shadowAll(el, '.page-tool')).toHaveLength(2)

          // The page fills the screen between the bars, at its own shape.
          const phone = shadow(el, '.phone')!.getBoundingClientRect()
          const page = shadow(el, 'iframe')!.getBoundingClientRect()
          const view = shadow(el, '.view')!.getBoundingClientRect()
          expect(page.width).toBeCloseTo(phone.width - 14, 0)
          expect(Math.abs(page.height - view.height)).toBeLessThan(2)
          expect(phone.height).toBeGreaterThan(phone.width * 1.9)
        })

        it('leaves the bars out around a picture of the whole screen', async () => {
          // 120x260 is a phone's screen; the page on it was 402x714.
          const el = await mountBrowser({ ...portraitTrace, metadata: onPhone })
          await settle(el)

          expect(shadowAll(el, '.phone')).toHaveLength(1)
          expect(shadowAll(el, '.phone-bar')).toHaveLength(0)
        })

        it('keeps the browser window for a phone lying on its side', async () => {
          const el = await mountBrowser({
            ...loginTrace,
            metadata: {
              ...onPhone,
              viewport: { ...onPhone.viewport, width: 874, height: 330 }
            }
          })
          await settle(el)

          expect(shadowAll(el, '.phone')).toHaveLength(0)
          expect(shadowAll(el, FRAME_DOT)).toHaveLength(3)
        })

        it('leaves a trace with no device in the browser frame', async () => {
          const el = await mountBrowser(portraitTrace)
          await settle(el)

          expect(shadowAll(el, DEVICE_CHROME)).toHaveLength(0)
          expect(shadowAll(el, FRAME_DOT)).toHaveLength(3)
        })
      })

      it('holds a capture wider than the pane inside it too', async () => {
        const el = await mountBrowser(landscapeTrace)
        await settle(el)

        // The axis the old rule did bound: a fit that swapped to the height
        // alone draws this 320x200 capture 640px wide in a 400px pane.
        const img = await resizeScreenshotPane(
          el,
          ...paneFor(el, { w: 400, h: 400 })
        )

        const pane = clipRect(el)
        const box = img.getBoundingClientRect()
        expect(box.width).toBeLessThanOrEqual(pane.width + 1)
        expect(box.height).toBeLessThanOrEqual(pane.height + 1)
        expect(box.width).toBeCloseTo(pane.width, 0)
      })
    })
  })

  describe('address-bar fallbacks', () => {
    it('falls back to the metadata URL when the capture carries none', async () => {
      const el = await mountBrowser({
        mutations: urllessTrace.mutations,
        metadata: urlMetadata
      })
      await replayedPage(el)
      await settle(el)

      expect(text(shadow(el, ADDRESS_BAR))).toBe(METADATA_URL)
    })

    it("shows 'unknown' when neither the capture nor the metadata has a URL", async () => {
      // The default metadata carries a viewport only.
      const el = await mountBrowser({ mutations: urllessTrace.mutations })
      await replayedPage(el)
      await settle(el)

      expect(text(shadow(el, ADDRESS_BAR))).toBe('unknown')
    })
  })
})
