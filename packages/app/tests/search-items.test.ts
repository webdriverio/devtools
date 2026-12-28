import { describe, expect, it } from 'vitest'
import type { CommandLog, NetworkRequest } from '@wdio/devtools-shared'

import {
  SEARCH_KIND,
  SearchIndex,
  type SearchSource
} from '../src/components/search/search-items.js'

const command = (
  title: string,
  timestamp: number,
  extra: Partial<CommandLog> = {}
): CommandLog => ({ command: 'click', title, args: [], timestamp, ...extra })

const request = (url: string, status = 200): NetworkRequest => ({
  id: url,
  url,
  method: 'GET',
  type: 'fetch',
  status,
  timestamp: 1,
  startTime: 1
})

const open = command('Page.navigate("/login")', 1, { testUid: 't1' })
const click = command('Element.click("#login")', 2, {
  testUid: 't1',
  snapshotText: '[Page: Shop — http://app.test/]\n  button "Pay now"  →  #pay'
})
const failed = command('expect.toHaveText("Paid")', 3, {
  testUid: 't2',
  callSource: '/repo/specs/pay.test.ts:12',
  error: { name: 'Error', message: 'still Pending' },
  snapshotText: '[Page: Shop — http://app.test/]\n  button "Pay now"  →  #pay'
})

const index = (source: Partial<SearchSource> = {}) =>
  new SearchIndex({
    commands: [open, click, failed],
    requests: [],
    logs: [],
    suites: [],
    views: [],
    ...source
  })

const labels = (found: ReturnType<SearchIndex['find']>) =>
  found.map(({ kind, items }) => [kind, items.map((item) => item.label)])

describe('SearchIndex', () => {
  it('suggests what failed before anything is typed', () => {
    expect(labels(index().find(''))).toEqual([
      [SEARCH_KIND.FAILURE, ['Expect.toHaveText("Paid")']]
    ])
  })

  it('needs every word, in the label or the detail, in any case', () => {
    expect(labels(index().find('LOGIN click'))).toEqual([
      [SEARCH_KIND.ACTION, ['click #login']]
    ])
    expect(labels(index().find('pending'))).toEqual([
      [SEARCH_KIND.FAILURE, ['Expect.toHaveText("Paid")']]
    ])
    expect(labels(index().find('pay.test.ts:12'))).toEqual([
      [SEARCH_KIND.FAILURE, ['Expect.toHaveText("Paid")']]
    ])
    expect(index().find('login missing')).toEqual([])
  })

  it('finds the reads inside a wait, each once', () => {
    const wait = command('Browser.waitUntil()', 1, { id: 7 })
    const read = (at: number, title: string) =>
      command(title, at, { command: 'getText', parentId: 7 })
    const commands = [
      wait,
      read(2, 'Element.getText("#total")'),
      read(3, 'Element.getText("#total")'),
      read(4, 'Element.getText("#state")')
    ]
    const [group] = index({ commands }).find('gettext')
    expect(group.items).toHaveLength(2)
    expect(group.items[0].target).toEqual({
      type: 'command',
      command: commands[1]
    })
  })

  it('finds what stands past the end of the label it shows', () => {
    const [group] = index({
      requests: [request(`http://app.test/?q=${'x'.repeat(400)}&token=late`)]
    }).find('token=late')

    expect(group.items[0].label.length).toBeLessThanOrEqual(300)
  })

  it('finds page text at the first action that saw it, once', () => {
    const [group] = index().find('pay now')

    expect(group.kind).toBe(SEARCH_KIND.PAGE)
    expect(group.items).toHaveLength(1)
    expect(group.items[0].target).toEqual({ type: 'command', command: click })
  })

  it('puts the group with the best answer first', () => {
    const found = index({
      requests: [request('http://app.test/api/orders')],
      views: [
        {
          kind: SEARCH_KIND.VIEW,
          label: 'Orders panel',
          target: { type: 'tab', label: 'Orders' }
        }
      ]
    }).find('orders')

    expect(found.map(({ kind }) => kind)).toEqual([
      SEARCH_KIND.VIEW,
      SEARCH_KIND.REQUEST
    ])
  })

  it('opens a live test on its first action', () => {
    const [group] = index({
      suites: [
        {
          root: {
            uid: 'root',
            title: 'checkout',
            tests: [{ uid: 't1', title: 'signs in', state: 'passed' }]
          }
        }
      ]
    }).find('signs')

    expect(group.items[0]).toMatchObject({
      detail: 'checkout',
      target: { type: 'test', uid: 't1' }
    })
  })

  it("opens a trace's group on the first action inside it", () => {
    const [group] = index({
      groups: [
        {
          group: {
            callId: 'g1',
            title: 'pays by card',
            startTime: 2,
            endTime: 3,
            children: [{ commandIndex: 1 }]
          }
        }
      ] as SearchSource['groups']
    }).find('card')

    expect(group.items[0].target).toEqual({ type: 'command', command: click })
  })

  it('lists eight of a kind and counts the rest, and more of them when asked', () => {
    const items = index({
      requests: Array.from({ length: 11 }, (_, i) => request(`/item/${i}`))
    })
    const [group] = items.find('/item')
    expect(group.items).toHaveLength(8)
    expect(group.more).toBe(3)

    const [opened] = items.find('/item', new Map([[group.kind, 1]]))
    expect(opened.items).toHaveLength(11)
    expect(opened.more).toBe(0)
  })
})
