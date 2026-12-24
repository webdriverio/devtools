// What a debugging agent needs from a trace another tool wrote, over each of its formats.

import { describe, expect, it } from 'vitest'
import { traceActionDetail } from '../src/action-detail.js'
import { traceActions } from '../src/action-list.js'
import { traceConsole } from '../src/console.js'
import { traceErrors } from '../src/errors.js'
import { traceNetwork } from '../src/network.js'
import { traceNetworkRequest } from '../src/network-request.js'
import { traceScreenshot } from '../src/trace-screenshot.js'
import { traceSnapshot } from '../src/trace-snapshot.js'
import { traceSummary } from '../src/summary.js'
import type { TestNode } from '../src/types.js'
import { fixtures, openFixture } from './traces.js'

// The elements the fixture spec acted on, as the tree built from that tool's DOM snapshots locates them.
const HEADING = 'heading[3] "Checkboxes"  →  //h3[contains(., "Checkboxes")]'
const FIRST_CHECKBOX = '#checkboxes > input:nth-of-type(1)'
const SECOND_CHECKBOX = '#checkboxes > input:nth-of-type(2)'

const FOREIGN = fixtures
  .map(({ zipName }) => zipName)
  .filter((zipName) => zipName.startsWith('foreign-'))

function nodes(tests: readonly TestNode[]): TestNode[] {
  return tests.flatMap((node) => [node, ...nodes(node.children ?? [])])
}

describe('a trace another tool wrote', () => {
  it('has a fixture of each of its formats', () => {
    expect(FOREIGN.length).toBeGreaterThanOrEqual(2)
  })

  it('opens a runner step the summary names as the one action it mirrors', async () => {
    // The older format records an assertion twice, as a runner step and as the browser call under it.
    const handle = await openFixture(
      FOREIGN.find((zipName) => zipName.includes('1.61'))!
    )
    const step = nodes(traceSummary(handle).tests ?? []).find(
      (node) => node.title === 'Expect "soft toHaveCount"'
    )
    expect(step).toBeDefined()
    expect(traceActionDetail(handle, step!.callId)).toMatchObject({
      status: 'failed',
      title: 'Expect "soft toHaveCount"'
    })
    expect(() =>
      traceActionDetail(
        handle,
        nodes(traceSummary(handle).tests ?? [])[0]!.callId
      )
    ).toThrow(/no action/)
  })

  describe.each(FOREIGN)('%s', (zipName) => {
    it('names the failed assertion with its expected and actual values, without colour codes', async () => {
      const handle = await openFixture(zipName)
      const first = traceSummary(handle).firstError
      expect(first).toMatchObject({ kind: 'action' })
      const detail = traceActionDetail(handle, first!.callId!)
      expect(detail.error?.message).toContain('Expected: 3')
      expect(detail.error?.message).toContain('Received: 2')
      expect(JSON.stringify(detail)).not.toContain('\\u001b')
    })

    it('shows the source around the failed call', async () => {
      const handle = await openFixture(zipName)
      const detail = traceActionDetail(
        handle,
        traceSummary(handle).firstError!.callId!
      )
      expect(detail.source?.find((line) => line.startsWith('>'))).toContain(
        'toHaveCount(3'
      )
    })

    it('lists the uncaught page error with the console errors', async () => {
      const handle = await openFixture(zipName)
      const messages = traceErrors(handle)
        .items.filter((error) => error.kind === 'console')
        .map((error) => error.message)
      expect(messages).toEqual(
        expect.arrayContaining([
          'fixture: an error line',
          expect.stringContaining('fixture: uncaught page error')
        ])
      )
      expect(
        traceConsole(handle, { levels: ['error'], text: 'uncaught' }).total
      ).toBe(1)
    })

    it('gives every console error its text, the messages the browser wrote itself included', async () => {
      const page = traceConsole(await openFixture(zipName))
      expect(page.items.length).toBeGreaterThan(0)
      expect(page.items.filter((line) => line.text === '')).toEqual([])
      expect(
        page.items.some((line) =>
          line.text.startsWith('Failed to load resource')
        )
      ).toBe(true)
    })

    it('titles each action with what it acted on', async () => {
      const titles = traceActions(await openFixture(zipName)).items.map(
        (row) => row.title
      )
      expect(titles).toEqual(
        expect.arrayContaining([
          "Check getByRole('checkbox').first()",
          "Uncheck getByRole('checkbox').nth(1)",
          // The older format keeps an assertion's locator only in its arguments.
          expect.stringMatching(/^Expect "soft toHaveCount"/)
        ])
      )
    })

    it('reads a request that failed in transport as status 0 with no duration', async () => {
      const failed = traceNetwork(await openFixture(zipName), {
        status: ['error']
      }).items
      expect(failed.map((row) => row.status).sort()).toEqual([0, 0, 404])
      for (const row of failed) {
        expect(row.durationMs === undefined || row.durationMs >= 0).toBe(true)
      }
    })

    it("returns the page's HTML when asked for its document's body", async () => {
      const handle = await openFixture(zipName)
      const document = traceNetwork(handle, { url: '/checkboxes' }).items.find(
        (row) => row.type === 'document'
      )
      const detail = await traceNetworkRequest(handle, document!.id, {
        body: true
      })
      expect(detail.body).toContain('Checkboxes')
    })

    it('returns the page tree at every action from the page load on, and none before it', async () => {
      const handle = await openFixture(zipName)
      const rows = traceActions(handle).items
      const loaded = rows.findIndex((row) => row.title.startsWith('Navigate'))
      expect(loaded).toBeGreaterThan(0)
      for (const row of rows.slice(0, loaded)) {
        expect(traceSnapshot(handle, row.callId)).toBeUndefined()
      }
      for (const row of rows.slice(loaded)) {
        const snapshot = traceSnapshot(handle, row.callId)
        expect(snapshot?.header).toBe(
          '[Page: The Internet — https://the-internet.herokuapp.com/checkboxes]'
        )
        expect(snapshot?.items.map((line) => line.trim())).toEqual(
          expect.arrayContaining([
            HEADING,
            `checkbox ∈ "Checkboxes"  →  ${FIRST_CHECKBOX}`,
            `checkbox ∈ "Checkboxes"  →  ${SECOND_CHECKBOX}`
          ])
        )
      }
    })

    it('shows an action the page after it, and one with no capture of its own the latest earlier one', async () => {
      const handle = await openFixture(zipName)
      const rows = traceActions(handle).items
      const check = rows.find((row) => row.title.startsWith('Check '))!
      expect(traceSnapshot(handle, check.callId)?.capture).toMatchObject({
        callId: check.callId,
        own: true
      })
      const closing = rows.find((row) => row.title === 'Close context')!
      expect(traceSnapshot(handle, closing.callId)?.capture).toMatchObject({
        own: false
      })
    })

    it('narrows the tree to a locator or a text', async () => {
      const handle = await openFixture(zipName)
      const failed = traceSummary(handle).firstError!.callId!
      expect(
        traceSnapshot(handle, failed, { locator: SECOND_CHECKBOX })
      ).toMatchObject({
        matches: 1,
        items: [`checkbox ∈ "Checkboxes"  →  ${SECOND_CHECKBOX}`]
      })
      expect(traceSnapshot(handle, failed, { text: 'fork me' })).toMatchObject({
        matches: 1
      })
    })

    it('shows the page at the failed action', async () => {
      const handle = await openFixture(zipName)
      const shot = await traceScreenshot(
        handle,
        traceSummary(handle).firstError!.callId!
      )
      expect(shot).toHaveProperty('bytes')
    })
  })
})
