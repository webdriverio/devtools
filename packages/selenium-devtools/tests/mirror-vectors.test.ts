// Runs packages/shared/mirror-vectors.json against the TypeScript side of every
// function Selenium for Python mirrors. It lives here because this is the JS
// twin of Selenium for Python and the one package that reaches shared, core and
// the wait tracking alike. The Python runner is tests/test_mirror_vectors.py.
import type * as NodeCrypto from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  CaptureTimingRecord,
  CommandLog,
  NetworkRequest
} from '@wdio/devtools-shared'
import {
  baselineResponsesPath,
  requestDestination,
  liveMcpHint,
  replaysPageLoads,
  captureMaskPrelude,
  createSecretRedactor,
  redactsTypedText,
  deviceFromCapabilities,
  isNativeAppSession,
  isNetworkTwin,
  isRedirectHop,
  keepsPageBody,
  navigationIdOf,
  redirectKeepsBody,
  redirectTarget,
  resolveCaptureMask,
  resolveSecrets,
  heldTraceItems,
  mergeDrainPayloads,
  resourceUrlKey,
  RUNNER_ENV,
  skipsCapture,
  typedText,
  isOrderReplayResult,
  isPageSeq,
  orderRecordingPrelude,
  orderReplayPreload,
  replaysInOrder,
  replayGuardOf,
  replayGuardPreload,
  replayPathKey,
  type CaptureMaskOptions,
  type OrderReplayStep,
  type ReplayOrder
} from '@wdio/devtools-shared'
import {
  applyPerformanceData,
  captureCeilingsApply,
  chromeMajorVersion,
  drainHeldTraceData,
  finalFrameStamp,
  hasPopupBidiHang,
  formatCaptureTimingSummary,
  handleBidiFetchError,
  handleBidiRequestSent,
  forgetStartedResponse,
  handleBidiResponseStarted,
  addInterceptParams,
  interceptParams,
  blockedRequestOf,
  provideResponseParams,
  ReplayResponder,
  BlockedRequests,
  bytesText,
  NetworkTwinLinker,
  networkRowId,
  resolveAdapterOutputDir,
  resolveRunId,
  SessionCapturerBase,
  summarizeCaptureTiming,
  OrderedReplay,
  configureOrderRecording,
  withOrderRecording,
  type BidiHandlerSinks,
  type CapturedPerformancePayload,
  type CaptureTimingSummary,
  type StartedResponse
} from '@wdio/devtools-core'
import { TestCapture } from '@wdio/devtools-core/test-capture'
import { rememberElementLocator } from '../src/helpers/element-locators.js'
import {
  tagElementConditions,
  trackWaits,
  waitPollOf,
  waitRowName
} from '../src/wait-tracking.js'
import type { Patchable, WaitScope } from '../src/types.js'

// selenium-webdriver ships no types; tests reach it through require as the other suites here do.
const sw = createRequire(import.meta.url)('selenium-webdriver')

const randomDraw = vi.hoisted(() => ({ value: 0, bounds: [] as number[] }))

vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeCrypto>()
  return {
    ...actual,
    randomInt: (max: number) => {
      randomDraw.bounds.push(max)
      return randomDraw.value
    }
  }
})

const VECTORS_PATH = fileURLToPath(
  new URL('../../shared/mirror-vectors.json', import.meta.url)
)

interface Section<C> {
  cases: C[]
  [key: string]: unknown
}
type Named = { name: string }

const vectors = JSON.parse(fs.readFileSync(VECTORS_PATH, 'utf8')) as {
  notCovered: Record<string, string>
  sections: Record<string, Section<Named>>
}

function section<C extends Named>(name: string): Section<C> {
  return vectors.sections[name] as Section<C>
}

const RUNNERS = [
  'assertionTarget',
  'nativeSession',
  'runId',
  'outputDir',
  'commandRowId',
  'waitPollKeys',
  'nestedWaitIdentity',
  'performancePayload',
  'waitRowNaming',
  'finalFrameStamp',
  'captureTimingSummary',
  'collectorMaskPrelude',
  'resourceUrlKey',
  'captureGate',
  'secretResolution',
  'secretRedaction',
  'typedSecret',
  'popupBidiHang',
  'replayAnswers',
  'baselineResponsesPath',
  'replayBidiParams',
  'replaysPageLoads',
  'replayUrls',
  'networkTwin',
  'networkTwinPairing',
  'redirectTarget',
  'redirectHop',
  'redirectKeepsBody',
  'keepsPageBody',
  'pageBodyText',
  'pageLoadNavigation',
  'networkRowId',
  'failedAfterResponse',
  'drainRounds',
  'orderScripts',
  'orderPlaces',
  'orderedReplayRelease',
  'replayGuard',
  'replayBlocked',
  'requestDestination',
  'liveMcpHint'
]

it('runs every section the vectors file declares', () => {
  expect(Object.keys(vectors.sections).sort()).toEqual([...RUNNERS].sort())
})

/** Groups must partition the observed values the same way: equal names exactly where values are equal. */
function expectSameGrouping<T>(observed: T[], names: string[]): void {
  expect(observed.length, 'one observed value per named call').toBe(
    names.length
  )
  for (let i = 0; i < observed.length; i++) {
    for (let j = i + 1; j < observed.length; j++) {
      expect(
        observed[i] === observed[j],
        `items ${i} and ${j} (${names[i]}, ${names[j]})`
      ).toBe(names[i] === names[j])
    }
  }
}

describe('assertionTarget', () => {
  type Step =
    | { remember: unknown; selector: string | null }
    | { rememberMany: { prefix: string; count: number; selector: string } }
    | { lookup: unknown; expect: string | null }
    | { resolve: unknown[]; expect: string | null }

  const value = (raw: unknown): unknown => {
    const repeat = (raw as { $repeat?: [string, number] } | null)?.$repeat
    return repeat ? repeat[0].repeat(repeat[1]) : raw
  }

  for (const c of section<Named & { steps: Step[] }>('assertionTarget').cases) {
    it(c.name, async () => {
      // The registry is module state; a fresh module is an empty registry.
      vi.resetModules()
      const registry = await import('@wdio/devtools-core/read-value-locators')
      for (const step of c.steps) {
        if ('remember' in step) {
          registry.rememberReadValue(
            value(step.remember),
            step.selector ?? undefined
          )
        } else if ('rememberMany' in step) {
          const { prefix, count, selector } = step.rememberMany
          for (let i = 0; i < count; i++) {
            registry.rememberReadValue(`${prefix}${i}`, selector)
          }
        } else if ('lookup' in step) {
          expect(
            registry.selectorForReadValue(value(step.lookup)) ?? null
          ).toBe(step.expect)
        } else {
          expect(
            registry.resolveAssertTargetFromArgs(step.resolve.map(value)) ??
              null
          ).toBe(step.expect)
        }
      }
    })
  }
})

describe('nativeSession', () => {
  for (const c of section<
    Named & {
      capabilities: unknown
      expect: { nativeApp: boolean; platform: string | null }
    }
  >('nativeSession').cases) {
    it(c.name, () => {
      expect({
        nativeApp: isNativeAppSession(c.capabilities),
        platform: deviceFromCapabilities(c.capabilities)?.platform ?? null
      }).toEqual(c.expect)
    })
  }
})

describe('failedAfterResponse', () => {
  const request = {
    request: { request: 'S1', url: 'https://x/app.v2.js', method: 'GET' },
    timestamp: 1
  }
  for (const c of section<
    Named & {
      started: unknown
      completed?: unknown
      failure: unknown
      expect: {
        status: number
        statusText: string
        error: string
        responseHeaders: Record<string, string> | null
      }
    }
  >('failedAfterResponse').cases) {
    it(c.name, () => {
      const closed: NetworkRequest[] = []
      const sinks: BidiHandlerSinks = {
        pushConsoleLog: () => {},
        pushNetworkRequest: () => {},
        replaceNetworkRequest: (_id, entry) => closed.push(entry)
      }
      const rows = new Map<string, NetworkRequest>()
      const started = new Map<string, StartedResponse>()
      const log = () => {}
      if (c.started) {
        handleBidiResponseStarted(c.started, started, log)
      }
      if (c.completed) {
        forgetStartedResponse(c.completed, started)
      }
      handleBidiRequestSent(request, rows, sinks, log)
      handleBidiFetchError(c.failure, rows, sinks, log, started)
      const row = closed.at(-1)
      expect({
        status: row?.status,
        statusText: row?.statusText,
        error: row?.error,
        responseHeaders: row?.responseHeaders ?? null
      }).toEqual(c.expect)
    })
  }
})

describe('networkRowId', () => {
  for (const c of section<
    Named & { requestId: string; redirectCount: unknown; expect: string }
  >('networkRowId').cases) {
    it(c.name, () => {
      expect(networkRowId(c.requestId, c.redirectCount)).toBe(c.expect)
    })
  }
})

describe('drainRounds', () => {
  type Payload = Record<string, unknown>
  for (const c of section<
    Named & {
      held?: unknown
      merge?: [Payload, Payload]
      rounds?: {
        first: Payload
        replies?: (Payload | null)[]
        repeatReply?: Payload
      }
      expect: unknown
      drains?: number
    }
  >('drainRounds').cases) {
    it(c.name, async () => {
      if (c.merge) {
        expect(mergeDrainPayloads(...c.merge)).toEqual(c.expect)
        return
      }
      if (!c.rounds) {
        expect(heldTraceItems(c.held)).toBe(c.expect)
        return
      }
      const { first, replies = [], repeatReply } = c.rounds
      let drains = 0
      const merged = (await drainHeldTraceData<Payload>(first, async () =>
        repeatReply ? repeatReply : (replies[drains++] ?? null)
      )) as Payload & { mutations: unknown[] }
      if (repeatReply) {
        const { mutationCount, ...rest } = c.expect as Payload
        expect(merged.mutations).toHaveLength(mutationCount as number)
        expect(merged).toMatchObject(rest)
        expect(merged.mutations.length - 1).toBe(c.drains)
        return
      }
      expect(merged).toEqual(c.expect)
      expect(drains).toBe(c.drains)
    })
  }
})

describe('popupBidiHang', () => {
  for (const c of section<
    Named & {
      capabilities: unknown
      expect: { major: number | null; affected: boolean; ceilings: boolean }
    }
  >('popupBidiHang').cases) {
    it(c.name, () => {
      expect({
        major: chromeMajorVersion(c.capabilities) ?? null,
        affected: hasPopupBidiHang(c.capabilities),
        ceilings: captureCeilingsApply(c.capabilities)
      }).toEqual(c.expect)
    })
  }
})

describe('runId', () => {
  const runId = section<
    Named & { env: string | null; expect: 'inherited' | 'generated' }
  >('runId')
  const saved = process.env[RUNNER_ENV.RUN_ID]
  afterEach(() => {
    if (saved === undefined) {
      delete process.env[RUNNER_ENV.RUN_ID]
    } else {
      process.env[RUNNER_ENV.RUN_ID] = saved
    }
  })

  it('publishes to the variable the vectors name', () => {
    expect(RUNNER_ENV.RUN_ID).toBe(runId.envVar)
  })

  for (const c of runId.cases) {
    it(c.name, () => {
      if (c.env === null) {
        delete process.env[RUNNER_ENV.RUN_ID]
      } else {
        process.env[RUNNER_ENV.RUN_ID] = c.env
      }
      const id = resolveRunId()
      if (c.expect === 'inherited') {
        expect(id).toBe(c.env)
      } else {
        expect(id).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
        )
        expect(process.env[RUNNER_ENV.RUN_ID]).toBe(id)
      }
    })
  }
})

describe('outputDir', () => {
  type Input = {
    userConfiguredDir?: string
    testFilePath?: string
    fallbackDir?: string
  }
  let root: string
  beforeEach(() => {
    root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'mirror-vectors-'))
    )
  })
  afterEach(() => {
    for (const dir of fs.readdirSync(root, { recursive: true })) {
      fs.chmodSync(path.join(root, String(dir)), 0o755)
    }
    fs.rmSync(root, { recursive: true, force: true })
  })
  const at = (rel: string) =>
    path.join(root, ...rel.replace('<installed>', 'node_modules').split('/'))

  for (const c of section<
    Named & {
      dirs: string[]
      readOnly?: string[]
      input: Input
      expect: string
    }
  >('outputDir').cases) {
    it(c.name, (ctx) => {
      for (const dir of c.dirs) {
        fs.mkdirSync(at(dir), { recursive: true })
      }
      for (const dir of c.readOnly ?? []) {
        fs.chmodSync(at(dir), 0o555)
        try {
          fs.accessSync(at(dir), fs.constants.W_OK)
          ctx.skip()
        } catch {
          // Unwritable, which is what the case needs; root ignores the mode.
        }
      }
      const input = Object.fromEntries(
        Object.entries(c.input).map(([k, v]) => [k, v === '' ? '' : at(v)])
      )
      expect(resolveAdapterOutputDir(input)).toBe(at(c.expect))
    })
  }
})

describe('commandRowId', () => {
  const ids = section<Named & { draw: number; ids: number[] }>('commandRowId')
  class Capturer extends SessionCapturerBase {}

  for (const c of ids.cases) {
    it(c.name, () => {
      randomDraw.value = c.draw
      randomDraw.bounds.length = 0
      const capturer = new Capturer()
      expect(randomDraw.bounds).toEqual([ids.randomBound])
      const sent = c.ids.map(() =>
        capturer.sendCommand({ command: 'click' } as CommandLog)
      )
      expect(sent).toEqual(c.ids)
      expect(c.ids[0]).toBe(c.draw * (ids.rowsPerProcess as number))
      expect(Number.isSafeInteger(c.ids.at(-1))).toBe(true)
    })
  }
})

/** A fake `driver.wait` that evaluates its condition once per poll, synchronously. */
function fakeWaitProto(polls: () => number): Patchable {
  const proto: Patchable = {
    wait(condition: () => unknown) {
      for (let i = 0; i < polls(); i++) {
        condition()
      }
      return true
    }
  }
  trackWaits(proto, () => {})
  return proto
}

describe('waitPollKeys', () => {
  type Call = { command: string; args: unknown[]; selector: string | null }
  const poll = (call: Call) =>
    waitPollOf(call.command, call.args, call.selector ?? undefined)

  for (const c of section<
    Named & { polls?: Call[][]; expect?: string[][]; outsideWait?: Call[] }
  >('waitPollKeys').cases) {
    it(c.name, () => {
      if (c.outsideWait) {
        for (const call of c.outsideWait) {
          expect(poll(call)).toBeUndefined()
        }
        return
      }
      const polls = c.polls ?? []
      const keys: string[] = []
      const scopes = new Set<WaitScope>()
      let index = 0
      const proto = fakeWaitProto(() => polls.length)
      ;(proto.wait as (cond: () => void) => unknown)(() => {
        for (const call of polls[index++]) {
          const found = poll(call)
          keys.push(found!.pollKey)
          scopes.add(found!.waitScope)
        }
      })
      expect(scopes.size).toBe(1)
      expectSameGrouping(keys, (c.expect ?? []).flat())
    })
  }
})

describe('nestedWaitIdentity', () => {
  let observed: WaitScope[] = []
  const record = () =>
    observed.push(waitPollOf('probe', [], undefined)!.waitScope)
  // Anonymous, with different bodies: only their source tells them apart.
  const CONDITIONS: Record<string, () => unknown> = {
    A: () => record() && 'A',
    B: () => record() && 'B',
    C: () => record() && 'C'
  }

  for (const c of section<
    Named & { outerPolls: string[][]; expect: string[][] }
  >('nestedWaitIdentity').cases) {
    it(c.name, () => {
      observed = []
      let index = 0
      const outer = fakeWaitProto(() => c.outerPolls.length)
      const inner = fakeWaitProto(() => 1)
      const startInner = (id: string) =>
        (inner.wait as (cond: () => unknown) => unknown)(CONDITIONS[id])
      ;(outer.wait as (cond: () => void) => unknown)(() => {
        for (const id of c.outerPolls[index++]) {
          startInner(id)
        }
      })
      expectSameGrouping(observed, c.expect.flat())
    })
  }
})

describe('performancePayload', () => {
  /** null and absent are one state on the wire: undefined is dropped, and Python writes None. */
  const withoutNulls = (value: unknown): unknown =>
    JSON.parse(JSON.stringify(value, (_k, v: unknown) => v ?? undefined))

  for (const c of section<
    Named & {
      payload: CapturedPerformancePayload | null
      navigatedUrl: string | null
      expect: { applied: boolean; row: Record<string, unknown> }
    }
  >('performancePayload').cases) {
    it(c.name, () => {
      const row = { command: 'url' } as CommandLog
      const applied = applyPerformanceData(
        row,
        c.payload ?? undefined,
        c.navigatedUrl ?? undefined
      )
      expect({ applied, row: withoutNulls(row) }).toEqual(c.expect)
    })
  }
})

describe('waitRowNaming', () => {
  type Locator = { using: string; value: string }
  type Condition = { factory: string; locator?: Locator; negated?: boolean }
  const BY: Record<string, (value: string) => unknown> = {
    'css selector': (v) => sw.By.css(v),
    id: (v) => sw.By.id(v),
    name: (v) => sw.By.name(v),
    xpath: (v) => sw.By.xpath(v),
    'link text': (v) => sw.By.linkText(v)
  }
  const by = ({ using, value }: Locator) => BY[using](value)

  const conditionOf = ({ factory, locator }: Condition): unknown => {
    if (factory === 'elementLocated') {
      return sw.until.elementLocated(by(locator!))
    }
    if (factory === 'elementVisible') {
      // The element a find returned, with the locator the adapter recorded for it.
      const element = new sw.WebElement({}, 'el-1')
      rememberElementLocator(element, by(locator!))
      return sw.until.elementIsVisible(element)
    }
    if (factory === 'titleIs') {
      return sw.until.titleIs('Secure Area')
    }
    return () => true
  }

  tagElementConditions(sw.until as Patchable)
  for (const c of section<
    Named & {
      condition: Condition
      expect: { command: string; selector: string | null }
    }
  >('waitRowNaming').cases) {
    // selenium-webdriver has no negated wait (Python's `until_not`), so that case has nothing to run here.
    it.skipIf(c.condition.negated)(c.name, () => {
      const { command, selector } = waitRowName(conditionOf(c.condition))
      expect({ command, selector: selector ?? null }).toEqual(c.expect)
    })
  }
})

describe('finalFrameStamp', () => {
  type Row = { command: string; timestamp: number }
  for (const c of section<
    Named & {
      commands: Row[]
      testStartMs: number
      lastCapturedTimestamp: number | null
      expect: Row | null
    }
  >('finalFrameStamp').cases) {
    it(c.name, () => {
      const stamp = finalFrameStamp(
        c.commands,
        c.testStartMs,
        c.lastCapturedTimestamp ?? undefined
      )
      expect(stamp).toEqual(c.expect)
    })
  }
})

describe('captureTimingSummary', () => {
  for (const c of section<
    Named & {
      wall: number | null
      file: string | null
      records: CaptureTimingRecord[]
      expect: { summary: CaptureTimingSummary; formatted: string }
    }
  >('captureTimingSummary').cases) {
    it(c.name, () => {
      const summary = summarizeCaptureTiming(c.records, c.wall ?? undefined)
      expect({
        summary,
        formatted: formatCaptureTimingSummary(summary, c.file ?? undefined)
      }).toEqual(c.expect)
    })
  }
})

describe('collectorMaskPrelude', () => {
  for (const c of section<
    Named & { options: CaptureMaskOptions; expect: string }
  >('collectorMaskPrelude').cases) {
    it(c.name, () => {
      expect(captureMaskPrelude(resolveCaptureMask(c.options))).toBe(c.expect)
    })
  }
})

describe('secretResolution', () => {
  for (const c of section<
    Named & {
      entries: unknown[]
      env: Record<string, string>
      expect: { secrets: string[]; warnings: string[] }
    }
  >('secretResolution').cases) {
    it(c.name, () => {
      expect(resolveSecrets(c.entries, c.env)).toEqual(c.expect)
    })
  }
})

describe('secretRedaction', () => {
  for (const c of section<
    Named & {
      secrets: string[]
      typed: string[]
      authHeaders?: boolean
      value: unknown
      expect: unknown
    }
  >('secretRedaction').cases) {
    it(c.name, () => {
      const redactor = createSecretRedactor(c.secrets, {
        authHeaders: c.authHeaders,
        typed: c.typed
      })
      expect(redactor ? redactor.redact(c.value) : c.value).toEqual(c.expect)
    })
  }
})

describe('typedSecret', () => {
  for (const c of section<
    Named & {
      parts: unknown
      fieldType: unknown
      answered?: boolean
      expect: { text: string; redacts: boolean }
    }
  >('typedSecret').cases) {
    it(c.name, () => {
      const text = typedText(c.parts)
      expect({
        text,
        redacts: redactsTypedText(text, c.fieldType, c.answered ?? true)
      }).toEqual(c.expect)
    })
  }
})

describe('resourceUrlKey', () => {
  for (const c of section<Named & { url: string; expect: string }>(
    'resourceUrlKey'
  ).cases) {
    it(c.name, () => {
      expect(resourceUrlKey(c.url)).toBe(c.expect)
    })
  }
})

describe('requestDestination', () => {
  for (const c of section<
    Named & {
      request: { destination?: unknown; initiatorType?: unknown }
      navigation?: string | null
      expect: string | null
    }
  >('requestDestination').cases) {
    it(c.name, () => {
      expect(requestDestination(c.request, c.navigation) ?? null).toBe(c.expect)
    })
  }
})

describe('replaysPageLoads', () => {
  for (const c of section<Named & { capabilities: unknown; expect: boolean }>(
    'replaysPageLoads'
  ).cases) {
    it(c.name, () => {
      expect(replaysPageLoads(c.capabilities)).toBe(c.expect)
    })
  }
})

describe('networkTwin', () => {
  type Row = Parameters<typeof isNetworkTwin>[0]
  for (const c of section<Named & { page: Row; driver: Row; expect: boolean }>(
    'networkTwin'
  ).cases) {
    it(c.name, () => {
      expect(isNetworkTwin(c.page, c.driver)).toBe(c.expect)
    })
  }
})

describe('replayBlocked', () => {
  for (const c of section<
    Named & {
      steps: [string, unknown?][]
      expect: unknown[]
      all: string[]
    }
  >('replayBlocked').cases) {
    it(c.name, () => {
      const blocked = new BlockedRequests()
      const taken: unknown[] = []
      for (const [step, value] of c.steps) {
        if (step === 'note') {
          blocked.note(value)
        } else {
          taken.push(blocked.take())
        }
      }
      expect(taken).toEqual(c.expect)
      expect(blocked.all).toEqual(c.all)
    })
  }
})

describe('replayGuard', () => {
  type Case = Named & { fn: string; input: unknown; expect: unknown }
  for (const c of section<Case>('replayGuard').cases) {
    it(c.name, () => {
      const got =
        c.fn === 'replayPathKey'
          ? replayPathKey(...(c.input as [string, string]))
          : c.fn === 'replayGuardOf'
            ? replayGuardOf(c.input as Parameters<typeof replayGuardOf>[0])
            : replayGuardPreload(c.input as { paths: string[] })
      expect(got).toEqual(c.expect)
    })
  }
})

describe('replayUrls', () => {
  for (const c of section<
    Named & {
      pageLoads: boolean
      responses: ConstructorParameters<typeof ReplayResponder>[0]
      requests?: ConstructorParameters<typeof ReplayResponder>[1]
      expect: string[]
    }
  >('replayUrls').cases) {
    it(c.name, () => {
      expect(
        new ReplayResponder(c.responses, c.requests).urls(c.pageLoads)
      ).toEqual(c.expect)
    })
  }
})

describe('replayAnswers', () => {
  type Step = ['start'] | ['request', string, string] | ['load', string]
  for (const c of section<
    Named & {
      responses: ConstructorParameters<typeof ReplayResponder>[0]
      requests?: ConstructorParameters<typeof ReplayResponder>[1]
      steps: Step[]
      expect: (string | null)[]
      counts?: ReturnType<ReplayResponder['takeCounts']>
    }
  >('replayAnswers').cases) {
    it(c.name, () => {
      const responder = new ReplayResponder(c.responses, c.requests)
      const served = c.steps.flatMap((step) => {
        if (step[0] === 'start') {
          responder.startTest()
          return []
        }
        const match =
          step[0] === 'load'
            ? responder.match('GET', step[1], true)
            : responder.match(step[1], step[2])
        return [
          match.kind === 'unrecorded'
            ? 'blocked'
            : match.kind === 'recorded'
              ? match.unanswered
                ? 'open'
                : match.failed
                  ? 'failed'
                  : (match.response?.body ?? null)
              : null
        ]
      })
      expect(served).toEqual(c.expect)
      if (c.counts) {
        expect(responder.takeCounts()).toEqual(c.counts)
      }
    })
  }
})

describe('replayBidiParams', () => {
  type Case = Named & { fn: string; input: unknown; expect: unknown }
  const run = (c: Case): unknown => {
    switch (c.fn) {
      case 'addInterceptParams':
        return addInterceptParams(c.input as string[])
      case 'interceptParams': {
        const { responses, requests, urls, pageLoads } = c.input as {
          responses: ConstructorParameters<typeof ReplayResponder>[0]
          requests?: ConstructorParameters<typeof ReplayResponder>[1]
          urls: string[]
          pageLoads: boolean
        }
        return interceptParams(
          new ReplayResponder(responses, requests),
          urls,
          pageLoads
        )
      }
      case 'addInterceptParamsByPath': {
        const { urls, whole } = c.input as { urls: string[]; whole: string[] }
        return addInterceptParams(urls, (url) => whole.includes(url))
      }
      case 'provideResponseParams': {
        const { request, response } = c.input as {
          request: string
          response: Parameters<typeof provideResponseParams>[1]
        }
        return provideResponseParams(request, response)
      }
      default:
        return blockedRequestOf(c.input) ?? null
    }
  }
  for (const c of section<Case>('replayBidiParams').cases) {
    it(c.name, () => {
      expect(run(c)).toEqual(c.expect)
    })
  }
})

describe('networkTwinPairing', () => {
  type Driver = {
    id: string
    url: string
    method: string
    wallTime: number
    endTime?: number
    status?: number
    responseHeaders?: Record<string, string>
  }
  type Page = {
    id: string
    url: string
    method: string
    type: 'fetch'
    timestamp: number
    requestBody?: string
    responseBody?: string
  }
  for (const c of section<
    Named & {
      drivers: Driver[]
      pages: Page[]
      expect: [string, string | null, string | null][]
    }
  >('networkTwinPairing').cases) {
    it(c.name, () => {
      const linker = new NetworkTwinLinker()
      for (const d of c.drivers) {
        linker.resolveDriver({
          ...d,
          type: 'fetch',
          timestamp: d.wallTime,
          startTime: d.wallTime
        })
      }
      const folds = c.pages.flatMap((page) =>
        linker
          .resolvePage({ ...page, startTime: 0 }, false)
          .map((row) => [
            row.id,
            row.requestBody ?? null,
            row.responseBody ?? null
          ])
      )
      expect(folds).toEqual(c.expect)
    })
  }
})

describe('baselineResponsesPath', () => {
  for (const c of section<Named & { testUid: string; expect: string }>(
    'baselineResponsesPath'
  ).cases) {
    it(c.name, () => {
      expect(baselineResponsesPath(c.testUid)).toBe(c.expect)
    })
  }
})

describe('redirectHop', () => {
  type Row = Omit<NetworkRequest, 'id' | 'method' | 'type'>
  for (const c of section<Named & { from: Row; next: Row; expect: boolean }>(
    'redirectHop'
  ).cases) {
    it(c.name, () => {
      expect(isRedirectHop(c.from, c.next)).toBe(c.expect)
    })
  }
})

describe('redirectKeepsBody', () => {
  for (const c of section<
    Named & { row: { status: number; method: string }; expect: boolean }
  >('redirectKeepsBody').cases) {
    it(c.name, () => {
      expect(redirectKeepsBody(c.row)).toBe(c.expect)
    })
  }
})

describe('keepsPageBody', () => {
  for (const c of section<
    Named & {
      navigation: unknown
      row: Parameters<typeof keepsPageBody>[1]
      expect: boolean
    }
  >('keepsPageBody').cases) {
    it(c.name, () => {
      expect(keepsPageBody(c.navigation, c.row)).toBe(c.expect)
    })
  }
})

describe('pageLoadNavigation', () => {
  for (const c of section<Named & { navigation: unknown; expect: string }>(
    'pageLoadNavigation'
  ).cases) {
    it(c.name, () => {
      expect(navigationIdOf(c.navigation)).toBe(c.expect)
    })
  }
})

describe('pageBodyText', () => {
  for (const c of section<
    Named & {
      bytes: Parameters<typeof bytesText>[0] | null
      expect: string | null
    }
  >('pageBodyText').cases) {
    it(c.name, () => {
      expect(bytesText(c.bytes ?? undefined) ?? null).toBe(c.expect)
    })
  }
})

describe('redirectTarget', () => {
  for (const c of section<
    Named & {
      row: {
        url: string
        status?: number
        responseHeaders: Record<string, string>
      }
      expect: string | null
    }
  >('redirectTarget').cases) {
    it(c.name, () => {
      expect(redirectTarget(c.row) ?? null).toBe(c.expect)
    })
  }
})

describe('captureGate', () => {
  for (const c of section<
    Named & {
      awaitingInitialFrame: boolean
      expect: { command: string; capture: boolean }
    }
  >('captureGate').cases) {
    it(c.name, () => {
      const capture = new TestCapture()
      capture.awaitingInitialFrame = c.awaitingInitialFrame
      const queued = capture.queue(
        c.expect.command,
        1,
        !skipsCapture(c.expect.command),
        [],
        [],
        async () => null
      )
      expect(queued !== undefined).toBe(c.expect.capture)
    })
  }
})

describe('orderScripts', () => {
  const fns: Record<string, () => string> = {
    orderRecordingPrelude,
    orderReplayPreload
  }
  for (const c of section<
    Named & { fn: string; recording?: boolean; input?: string; expect: string }
  >('orderScripts').cases) {
    it(c.name, () => {
      if (c.fn === 'withOrderRecording') {
        configureOrderRecording(c.recording)
        try {
          expect(withOrderRecording(c.input ?? '')).toBe(c.expect)
        } finally {
          configureOrderRecording(false)
        }
        return
      }
      expect(fns[c.fn]()).toBe(c.expect)
    })
  }
})

describe('orderPlaces', () => {
  for (const c of section<
    Named & { fn: string; input: never; expect: boolean }
  >('orderPlaces').cases) {
    it(c.name, () => {
      const checks: Record<string, (input: never) => boolean> = {
        isPageSeq,
        isOrderReplayResult,
        replaysInOrder
      }
      expect(checks[c.fn](c.input)).toBe(c.expect)
    })
  }
})

describe('orderedReplayRelease', () => {
  type Call = ['command', string] | ['waiting']
  for (const c of section<
    Named & {
      order: ReplayOrder
      held: [string, string][]
      refusedPage?: boolean
      notYetHeld?: number[]
      placed?: boolean
      calls: Call[]
      expect: string[][]
      report?: ReturnType<OrderedReplay['takeReport']>
    }
  >('orderedReplayRelease').cases) {
    it(c.name, async () => {
      const seen: string[] = []
      const ordered = new OrderedReplay(c.order, () => {})
      // A timer the page does not hold yet: its first `fire` reports it unseen.
      const notYetHeld = new Set(c.notYetHeld)
      await ordered.armPage({
        async step(step: OrderReplayStep) {
          const doc = step.event?.doc ?? 0
          if (step.step === 'expect') {
            return { seen: false, settled: true, doc }
          }
          const seq = step.event?.seq ?? -1
          const unseen = step.step === 'fire' && notYetHeld.delete(seq)
          seen.push(`${step.step} ${seq}${unseen ? ' not held yet' : ''}`)
          return { seen: !unseen, settled: true, doc }
        },
        addPreloadScript: async () => 'preload',
        removePreloadScript: async () => undefined
      })
      if (c.refusedPage) {
        await ordered.armPage({
          async step(step: OrderReplayStep) {
            seen.push(`refused ${step.step}`)
            return undefined
          },
          addPreloadScript: async () => {
            throw new Error('no BiDi')
          },
          removePreloadScript: async () => undefined
        })
      }
      for (const [method, url] of c.held) {
        ordered.hold({
          method,
          url,
          answer: async () => void seen.push(`answer ${url}`),
          fail: async () => void seen.push(`fail ${url}`)
        })
      }
      const released: string[][] = []
      for (const call of c.calls) {
        await (call[0] === 'command'
          ? ordered.beforeCommand(
              call[1],
              c.placed ? async () => void seen.push('placed') : undefined
            )
          : ordered.whileWaiting())
        released.push(seen.splice(0))
      }
      expect(released).toEqual(c.expect)
      if (c.report) {
        expect(ordered.takeReport()).toEqual(c.report)
      }
    })
  }
})

describe('liveMcpHint', () => {
  for (const c of section<Named & { url: string; expect: string[] }>(
    'liveMcpHint'
  ).cases) {
    it(c.name, () => {
      expect(liveMcpHint(c.url)).toEqual(c.expect)
    })
  }
})
