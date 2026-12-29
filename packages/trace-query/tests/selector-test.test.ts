import type { CommandLog, TraceMutation } from '@wdio/devtools-shared'
import { describe, expect, it } from 'vitest'
import { traceActions } from '../src/action-list.js'
import { traceTestSelector } from '../src/selector-test.js'
import type { TraceHandle } from '../src/types.js'
import { openNativeTrace } from './page-state-traces.js'
import { allPages, openFixture, openWritten } from './traces.js'

const T0 = 1_700_000_000_000

const node = (
  type: string,
  attributes: Record<string, string>,
  ...children: unknown[]
) => ({ type, props: { ...attributes, children } })

const opened = (
  url: string,
  at: number,
  ...body: unknown[]
): TraceMutation => ({
  type: 'childList',
  url,
  timestamp: T0 + at,
  removedNodes: [],
  addedNodes: [
    node('html', {}, node('body', { 'data-wdio-ref': 'body' }, ...body))
  ]
})

const added = (at: number, ...addedNodes: unknown[]): TraceMutation => ({
  type: 'childList',
  target: 'body',
  timestamp: T0 + at,
  removedNodes: [],
  addedNodes
})

const row = (
  command: string,
  from: number,
  to: number,
  more: Partial<CommandLog> = {}
): CommandLog => ({
  command,
  args: [],
  startTime: T0 + from,
  timestamp: T0 + to,
  ...more
})

/** A login that ends on another page: the click's document is stamped as the click ended, which is when the next row starts. */
const login = () =>
  openWritten({
    startTime: T0,
    commands: [
      row('url', 0, 100),
      row('setValue', 110, 200, {
        args: ['#pass', 'hunter2-long'],
        selector: '#pass'
      }),
      row('click', 210, 300),
      row('getText', 300, 400)
    ],
    mutations: [
      opened(
        'https://shop.test/login',
        50,
        node('input', { id: 'pass', type: 'password', value: 'hunter2-long' }),
        node('button', { class: 'go' }, 'Sign in'),
        node('button', {}, 'Cancel'),
        node('p', {}, node('b', {}, 'hunter2'), '-long'),
        node('p', {}, 'x'.repeat(2_000), node('b', {}, 'hunter2-'), 'long')
      ),
      opened(
        'https://shop.test/home',
        300,
        node('h1', {}, 'Welcome'),
        node('a', { href: '/out' }, 'Sign out')
      )
    ]
  })

async function idsOf(trace: Promise<TraceHandle>) {
  const handle = await trace
  return { handle, ids: traceActions(handle).items.map((a) => a.callId) }
}

describe('traceTestSelector', () => {
  it('names the one element a selector finds', async () => {
    const { handle, ids } = await idsOf(login())
    expect(traceTestSelector(handle, ids[0]!, '.go')).toEqual({
      callId: ids[0],
      url: 'https://shop.test/login',
      items: [expect.objectContaining({ tag: 'button', text: 'Sign in' })],
      total: 1
    })
  })

  it('lists several in document order, each with a locator of its own', async () => {
    const { handle, ids } = await idsOf(login())
    const found = traceTestSelector(handle, ids[0]!, 'button')
    expect(found).toMatchObject({
      items: [{ text: 'Sign in' }, { text: 'Cancel' }],
      total: 2
    })
    for (const { locator, text } of 'items' in found ? found.items : []) {
      expect(traceTestSelector(handle, ids[0]!, locator!)).toMatchObject({
        items: [{ text }],
        total: 1
      })
    }
  })

  it('finds none where the page has none', async () => {
    const { handle, ids } = await idsOf(login())
    expect(traceTestSelector(handle, ids[0]!, '#absent')).toMatchObject({
      items: [],
      total: 0
    })
  })

  it("reads WebdriverIO's text form", async () => {
    const { handle, ids } = await idsOf(login())
    expect(traceTestSelector(handle, ids[0]!, 'button*=Can')).toMatchObject({
      items: [{ text: 'Cancel' }]
    })
  })

  it('tries it on the page an action opened, and on the page before it for the action before', async () => {
    const { handle, ids } = await idsOf(login())
    const [, typed, click] = ids
    expect(traceTestSelector(handle, click!, '=Sign out')).toMatchObject({
      url: 'https://shop.test/home',
      total: 1
    })
    expect(traceTestSelector(handle, typed!, '=Sign out')).toMatchObject({
      url: 'https://shop.test/login',
      total: 0
    })
  })

  it('shows a wait the page it ended on, not the one its first poll saw', async () => {
    const { handle, ids } = await idsOf(
      openWritten({
        startTime: T0,
        commands: [
          row('waitForExist', 100, 500, { id: 1 }),
          row('isExisting', 110, 120, { parentId: 1 }),
          row('isExisting', 400, 410, { parentId: 1 }),
          row('click', 600, 700)
        ],
        mutations: [
          opened('https://shop.test/', 50),
          added(300, node('p', {}, 'Late')),
          added(650, node('p', {}, 'Later'))
        ]
      })
    )
    expect(traceTestSelector(handle, ids[0]!, 'p')).toMatchObject({
      items: [{ text: 'Late' }],
      total: 1
    })
  })

  it('says why it cannot try a selector', async () => {
    const { handle, ids } = await idsOf(login())
    expect(traceTestSelector(handle, ids[0]!, 'a:contains("x")')).toEqual({
      callId: ids[0],
      unavailable: ':contains cannot be tried on a recorded page'
    })
    const native = await idsOf(openNativeTrace())
    expect(
      traceTestSelector(native.handle, native.ids[0]!, '~start')
    ).toMatchObject({ unavailable: expect.stringContaining('a native app') })
  })

  it('does not let a selector find out a value the results mask', async () => {
    const { handle, ids } = await idsOf(login())
    for (const selector of [
      '[value^="hunter"]',
      '[value="hunter2-long"]',
      '//p[starts-with(., "hunter2")]',
      '//p[contains(., "hunter2-long")]',
      'b=hunter2',
      '//input[contains(@value, "ter2")]'
    ]) {
      expect(traceTestSelector(handle, ids[1]!, selector)).toMatchObject({
        total: 0
      })
    }
    expect(traceTestSelector(handle, ids[1]!, '[value]')).toMatchObject({
      total: 1
    })
  })

  it('finds a field whose id is also the password that was typed', async () => {
    const { handle, ids } = await idsOf(
      openWritten({
        startTime: T0,
        commands: [
          row('setValue', 0, 100, {
            args: ['#password', 'password'],
            selector: '#password'
          })
        ],
        mutations: [
          opened(
            'https://shop.test/',
            0,
            node('input', {
              id: 'password',
              type: 'password',
              class: 'field password'
            })
          )
        ]
      })
    )
    for (const selector of [
      '#password',
      '.password',
      'input[type="password"]'
    ]) {
      expect(traceTestSelector(handle, ids[0]!, selector)).toMatchObject({
        total: 1
      })
    }
  })

  it('does not let a part of a name find what it masks', async () => {
    const { handle, ids } = await idsOf(
      openWritten({
        startTime: T0,
        commands: [
          row('setValue', 0, 100, { args: ['#p', 'orchid'], selector: '#p' }),
          row('setValue', 110, 200, {
            args: ['#p', 'two words'],
            selector: '#p'
          })
        ],
        mutations: [
          opened(
            'https://shop.test/',
            0,
            node('input', { id: 'p', type: 'password' }),
            node('i', { id: 'orchid', class: 'my two words' })
          )
        ]
      })
    )
    for (const selector of [
      'i[id^="orc"]',
      '//i[contains(@id, "chid")]',
      'i.two'
    ]) {
      expect(traceTestSelector(handle, ids[0]!, selector)).toMatchObject({
        total: 0
      })
    }
  })

  it('masks a value whose start runs on from the element before it', async () => {
    const { handle, ids } = await idsOf(
      openWritten(
        {
          startTime: T0,
          commands: [row('url', 0, 100)],
          mutations: [
            opened(
              'https://shop.test/',
              50,
              node('p', {}, 'Open'),
              node('p', {}, 'access_token=', node('b', {}, 'abcd'), '1234')
            )
          ]
        },
        { redactPatterns: { queryParams: ['access_token'] } }
      )
    )
    expect(traceTestSelector(handle, ids[0]!, 'b=abcd')).toMatchObject({
      total: 0
    })
    expect(traceTestSelector(handle, ids[0]!, 'p=Open')).toMatchObject({
      total: 1
    })
  })

  it('keeps a value the caller names out of reach, a name of a field included', async () => {
    const { handle, ids } = await idsOf(
      openWritten(
        {
          startTime: T0,
          commands: [row('url', 0, 100)],
          mutations: [
            opened(
              'https://shop.test/',
              50,
              node('i', { class: 'customer-alice', id: 'customer-alice' })
            )
          ]
        },
        { redactPatterns: { text: ['customer-alice'] } }
      )
    )
    for (const selector of [
      '[class="customer-alice"]',
      '.customer-alice',
      '#customer-alice'
    ]) {
      expect(traceTestSelector(handle, ids[0]!, selector)).toMatchObject({
        total: 0
      })
    }
  })

  it('masks a value beside a long word, which reads as an image would', async () => {
    const { handle, ids } = await idsOf(
      openWritten({
        startTime: T0,
        commands: [
          row('setValue', 0, 100, {
            args: ['#pass', 'huntertwo'],
            selector: '#pass'
          })
        ],
        mutations: [
          opened(
            'https://shop.test/',
            50,
            node('input', { id: 'pass', type: 'password' }),
            node('p', {}, 'x'.repeat(300), node('b', {}, 'hunter'), 'two')
          )
        ]
      })
    )
    expect(traceTestSelector(handle, ids[0]!, 'b=hunter')).toMatchObject({
      total: 0
    })
  })

  it('gives no locator that is too long to give whole', async () => {
    const { handle, ids } = await idsOf(
      openWritten({
        startTime: T0,
        commands: [row('url', 0, 100)],
        mutations: [
          opened(
            'https://shop.test/',
            50,
            node('input', { id: `b${'x'.repeat(3_000)}` })
          )
        ]
      })
    )
    const found = traceTestSelector(handle, ids[0]!, 'input', {
      maxChars: 1_000
    })
    expect(found).toMatchObject({ items: [{ tag: 'input' }], total: 1 })
    expect('items' in found && found.items[0]).not.toHaveProperty('locator')
  })

  it('refuses a page too large to mask', async () => {
    let nested: unknown = 'x'.repeat(1024 * 1024)
    for (let depth = 0; depth < 33; depth++) {
      nested = node('div', {}, 'a', nested)
    }
    const { handle, ids } = await idsOf(
      openWritten({
        startTime: T0,
        commands: [row('url', 0, 100)],
        mutations: [opened('https://shop.test/', 50, nested)]
      })
    )
    expect(traceTestSelector(handle, ids[0]!, 'div')).toMatchObject({
      unavailable: expect.stringContaining('too large to mask')
    })
  })

  it('masks the start of a value a page cut short, beside the whole one and over several elements', async () => {
    const { handle, ids } = await idsOf(
      openWritten({
        startTime: T0,
        commands: [
          row('setValue', 0, 100, {
            args: ['#pass', 'hunter2-long'],
            selector: '#pass'
          })
        ],
        mutations: [
          opened(
            'https://shop.test/',
            50,
            node('input', { id: 'pass', type: 'password' }),
            node('p', {}, 'hunter2-long and hunter2-l…'),
            node('p', {}, node('b', {}, 'hunt'), 'er2-l…')
          )
        ]
      })
    )
    for (const selector of ['//p[contains(., "hunter2-l")]', 'b=hunt']) {
      expect(traceTestSelector(handle, ids[0]!, selector)).toMatchObject({
        total: 0
      })
    }
  })

  it('names no locator where the one it knows finds another element too', async () => {
    const list = () => node('ul', {}, node('li', {}, node('i', {})))
    const { handle, ids } = await idsOf(
      openWritten({
        startTime: T0,
        commands: [row('url', 0, 100)],
        mutations: [
          opened(
            'https://shop.test/',
            50,
            node('div', {}, list()),
            node('div', {}, list()),
            node('svg', {}, node('text', {}, 'Sales'))
          )
        ]
      })
    )
    const found = traceTestSelector(handle, ids[0]!, '*')
    const items = 'items' in found ? found.items : []
    expect(items.length).toBeGreaterThan(5)
    for (const { tag, locator } of items) {
      if (locator !== undefined) {
        expect(traceTestSelector(handle, ids[0]!, locator)).toMatchObject({
          items: [{ tag, locator }],
          total: 1
        })
      }
    }
  })

  it('says so when no page was open yet, and cuts a reason to the budget', async () => {
    const { handle, ids } = await idsOf(
      openWritten({
        startTime: T0,
        commands: [row('getTitle', 0, 10), row('url', 20, 100)],
        mutations: [opened('https://shop.test/', 50)]
      })
    )
    expect(traceTestSelector(handle, ids[0]!, 'a')).toMatchObject({
      unavailable: expect.stringContaining('none was open yet')
    })
    const long = traceTestSelector(handle, ids[1]!, `:${'x'.repeat(5_000)}`, {
      maxChars: 1_000
    })
    expect(JSON.stringify(long).length).toBeLessThanOrEqual(1_000)
  })

  it('pages many matches within the budget', async () => {
    const { handle, ids } = await idsOf(
      openWritten({
        startTime: T0,
        commands: [row('url', 0, 100)],
        mutations: [
          opened(
            'https://shop.test/',
            50,
            ...Array.from({ length: 60 }, (_, at) =>
              node('p', {}, `row ${at} ${'"\\'.repeat(200)}`)
            )
          )
        ]
      })
    )
    const pages = allPages((cursor) => {
      const page = traceTestSelector(handle, ids[0]!, 'p', {
        maxChars: 1_000,
        cursor
      })
      if ('unavailable' in page) {
        throw new Error(page.unavailable)
      }
      return page
    })
    expect(pages.length).toBeGreaterThan(1)
    expect(pages.flatMap(({ items }) => items)).toHaveLength(60)
    for (const page of pages) {
      expect(JSON.stringify(page).length).toBeLessThanOrEqual(1_000)
    }
  })

  it.each([
    'wdio-mocha-2026-11-10-ee505b9c.zip',
    'nightwatch-bdd-2026-11-10-ee505b9c.zip',
    'selenium-mocha-2026-11-10-ee505b9c.zip',
    'python-pytest-2026-11-10-ee505b9c.zip'
  ])('finds the login field of %s', async (zip) => {
    const { handle, ids } = await idsOf(openFixture(zip))
    const totals = ids.map((id) => traceTestSelector(handle, id, '#username'))
    expect(totals).toContainEqual(
      expect.objectContaining({
        total: 1,
        items: [{ tag: 'input', locator: '#username' }]
      })
    )
  })
})
