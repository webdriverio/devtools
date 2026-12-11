import {
  MASKED_VALUE,
  type CommandLog,
  type TraceMutation
} from '@wdio/devtools-shared'
import { describe, expect, it } from 'vitest'
import { MAX_TYPED_PASSWORDS } from '../src/constants.js'
import { typedPasswords } from '../src/typed-passwords.js'

function row(
  command: string,
  args: unknown[],
  fields: Partial<CommandLog> = {}
): CommandLog {
  return { command, args, timestamp: 0, ...fields }
}

/** A typing row as a trace reads back: every adapter's typing command is `setValue`. */
function fill(selector: string | undefined, ...values: unknown[]) {
  return row(
    'setValue',
    selector === undefined ? values : [selector, ...values],
    selector === undefined ? {} : { selector }
  )
}

function page(...inputs: Record<string, unknown>[]): TraceMutation {
  return {
    type: 'childList',
    addedNodes: [
      {
        type: 'form',
        props: {
          children: inputs.map((props) => ({ type: 'input', props }))
        }
      }
    ],
    removedNodes: [],
    timestamp: 0
  }
}

function typed(commands: CommandLog[], mutations: TraceMutation[] = []) {
  return typedPasswords({ commands, mutations }).map(({ text }) => text)
}

describe('typedPasswords', () => {
  it('reads the value after the selector, as WebdriverIO and Nightwatch record it', () => {
    expect(
      typed([fill('#password', 'hunter22'), fill('#username', 'tomsmith')])
    ).toEqual(['hunter22'])
  })

  it('reads the text Python records beside its characters', () => {
    const text = 'hunter22'
    expect(
      typed([fill('#password', { text, value: [...text], id: 'e.3' })])
    ).toEqual([text])
  })

  it('skips a Nightwatch locate strategy and joins keys sent as a list, keeping the parts', () => {
    const [found] = typedPasswords({
      commands: [
        row('setValue', ['css selector', '#pwd', ['hunter', '22', '']], {
          selector: '#pwd'
        })
      ],
      mutations: []
    })
    expect(found).toEqual({ text: 'hunter22', parts: ['hunter', '22', ''] })
  })

  it('finds a password field by the recorded DOM when the selector does not say so', () => {
    const commands = [
      fill('#login-key', 'hunter22'),
      fill('[name="user"]', 'tomsmith')
    ]
    expect(typed(commands)).toEqual([])
    expect(
      typed(commands, [
        page(
          { type: 'password', id: 'login-key' },
          { type: 'text', name: 'user' }
        )
      ])
    ).toEqual(['hunter22'])
  })

  it('matches a password input by its name as well as its id', () => {
    expect(
      typed(
        [fill('input[name=credential]', 'hunter22')],
        [page({ type: 'Password', name: 'credential' })]
      )
    ).toEqual(['hunter22'])
  })

  it('takes the field from the row that issued a typing row with no selector of its own', () => {
    expect(
      typed([
        row('waitUntil', [], { selector: '#username', id: 1 }),
        row('setValue', ['tomsmith'], { parentId: 1 })
      ])
    ).toEqual([])
  })

  it('counts typing that names no field as a password', () => {
    expect(typed([fill(undefined, 'opensesame')])).toEqual(['opensesame'])
  })

  it('counts keys typed at the focus only after the run last named a password field', () => {
    expect(
      typed([
        row('click', [], { selector: '#username' }),
        row('keys', ['tomsmith']),
        row('click', [], { selector: '#password' }),
        row('keys', ['hunter22']),
        row('keys', ['Enter']),
        row('keys', [['Arrow Left', 'Back space', 'Tab']])
      ])
    ).toEqual(['hunter22'])
    expect(typed([row('keys', ['opensesame'])])).toEqual([])
  })

  it('leaves out a masked, short or repeated value and rows that type nothing', () => {
    expect(
      typed([
        fill('#password', MASKED_VALUE),
        fill('#password', 'abc'),
        fill('#password', 'hunter22'),
        fill('#password', 'hunter22'),
        row('clearValue', ['#password'], { selector: '#password' }),
        row('click', ['#password'], { selector: '#password' })
      ])
    ).toEqual(['hunter22'])
  })

  it('finds a field whose type was set to password after it was added', () => {
    const added: TraceMutation = {
      type: 'childList',
      addedNodes: [
        {
          type: 'input',
          props: { type: 'text', id: 'login-key', 'data-wdio-ref': '7' }
        }
      ],
      removedNodes: [],
      timestamp: 0
    }
    const changed: TraceMutation = {
      type: 'attributes',
      attributeName: 'type',
      attributeValue: 'password',
      target: '7',
      addedNodes: [],
      removedNodes: [],
      timestamp: 1
    }
    const commands = [fill('#login-key', 'hunter22')]
    expect(typed(commands, [added])).toEqual([])
    expect(typed(commands, [added, changed])).toEqual(['hunter22'])
  })

  it('finds a field renamed after it was added', () => {
    const added: TraceMutation = {
      type: 'childList',
      addedNodes: [
        { type: 'input', props: { type: 'password', 'data-wdio-ref': '7' } }
      ],
      removedNodes: [],
      timestamp: 0
    }
    const renamed: TraceMutation = {
      type: 'attributes',
      attributeName: 'name',
      attributeValue: 'credential',
      target: '7',
      addedNodes: [],
      removedNodes: [],
      timestamp: 1
    }
    expect(
      typed([fill('[name=credential]', 'hunter22')], [added, renamed])
    ).toEqual(['hunter22'])
  })

  it.each([
    ['an escaped id', '#login\\.key'],
    ['a quoted attribute', '[id="login.key"]'],
    ['a single-quoted attribute', "input[name='login.key']"],
    ['an unquoted attribute', '[id=login.key]'],
    ['an XPath attribute', '//input[@id="login.key"]']
  ])(
    'finds a field whose id holds punctuation through %s',
    (_how, selector) => {
      expect(
        typed(
          [fill(selector, 'hunter22')],
          [page({ type: 'password', id: 'login.key', name: 'login.key' })]
        )
      ).toEqual(['hunter22'])
    }
  )

  it('keeps each way a password was sent, so its parts are learned after it was typed whole', () => {
    const found = typedPasswords({
      commands: [
        fill('#password', 'SuperSecret9'),
        fill('#password', ['Super', 'Secret9'])
      ],
      mutations: []
    })
    expect(found).toEqual([
      { text: 'SuperSecret9' },
      { text: 'SuperSecret9', parts: ['Super', 'Secret9'] }
    ])
  })

  it(`refuses a trace typing passwords in more than ${MAX_TYPED_PASSWORDS} ways rather than redact only some`, () => {
    const commands = (count: number) =>
      Array.from({ length: count }, (_, at) =>
        fill('#password', `secret-${at}`)
      )
    expect(typed(commands(MAX_TYPED_PASSWORDS))).toHaveLength(
      MAX_TYPED_PASSWORDS
    )
    expect(() => typed(commands(MAX_TYPED_PASSWORDS + 1))).toThrow(
      /redact: false/
    )
  })

  it('walks a deeply nested page without overflowing the stack', () => {
    let node: unknown = { type: 'input', props: { type: 'password', id: 'k' } }
    for (let depth = 0; depth < 50_000; depth++) {
      node = { type: 'div', props: { children: [node] } }
    }
    const deep: TraceMutation = {
      type: 'childList',
      addedNodes: [node],
      removedNodes: [],
      timestamp: 0
    }
    expect(typed([fill('#k', 'hunter22')], [deep])).toEqual(['hunter22'])
  })

  it('walks a page with a very wide list without overflowing the stack', () => {
    const wide: TraceMutation = {
      type: 'childList',
      addedNodes: [
        {
          type: 'ul',
          props: {
            children: [
              ...Array.from({ length: 300_000 }, () => ({
                type: 'li',
                props: {}
              })),
              { type: 'input', props: { type: 'password', id: 'k' } }
            ]
          }
        }
      ],
      removedNodes: [],
      timestamp: 0
    }
    expect(typed([fill('#k', 'hunter22')], [wide])).toEqual(['hunter22'])
  })
})
