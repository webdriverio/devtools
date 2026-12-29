import { describe, expect, it } from 'vitest'

import { isCredentialHeader, MIN_SECRET_LENGTH } from '../src/redaction-walk.js'
import {
  createSecretRedactor,
  REDACTED_SECRET,
  resolveSecrets,
  secretVariants
} from '../src/secret-redaction.js'
import { MASKED_VALUE } from '../src/input-mask.js'

const SECRET = 'SuperSecretPassword!'

describe('resolveSecrets', () => {
  it('ignores a value shorter than the minimum and never echoes it', () => {
    const { secrets, warnings } = resolveSecrets(['abc'], {})
    expect(MIN_SECRET_LENGTH).toBe(4)
    expect(secrets).toEqual([])
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).not.toContain('abc')
  })

  it('reads an env entry when it resolves, not later', () => {
    const env: Record<string, string> = { LOGIN: SECRET }
    const { secrets } = resolveSecrets([{ env: 'LOGIN' }], env)
    env.LOGIN = 'changed-later'
    expect(secrets).toEqual([SECRET])
  })
})

describe('secretVariants', () => {
  it('lists each encoded form once, longest first', () => {
    expect(secretVariants(SECRET)).toEqual([
      'SuperSecretPassword%21',
      'SuperSecretPassword!'
    ])
  })
})

describe('createSecretRedactor', () => {
  const redactor = createSecretRedactor([SECRET])!

  it('is absent when there is nothing to redact', () => {
    expect(createSecretRedactor([])).toBeUndefined()
  })

  it('uses the page mask placeholder', () => {
    expect(REDACTED_SECRET).toBe(MASKED_VALUE)
    expect(redactor.redactString(`pw=${SECRET}`)).toBe(`pw=${MASKED_VALUE}`)
  })

  it('says where it replaces text', () => {
    const text = `a ${SECRET} b SuperSecretPassword%21`
    expect(redactor.spans(text)).toEqual([
      { start: 2, end: 2 + SECRET.length },
      { start: text.length - 22, end: text.length }
    ])
    expect(redactor.spans('nothing here')).toEqual([])
  })

  it('returns the value itself when nothing in it changed', () => {
    const value = { args: ['#username', 'tomsmith'], nested: [{ a: 1 }] }
    expect(redactor.redact(value)).toBe(value)
  })

  it('copies rather than mutates what it changes', () => {
    const value = { args: ['#password', SECRET], other: { keep: 1 } }
    const out = redactor.redact(value)
    expect(out).toEqual({
      args: ['#password', MASKED_VALUE],
      other: { keep: 1 }
    })
    expect(value.args[1]).toBe(SECRET)
    expect(out.other).toBe(value.other)
  })

  it('keeps an Error an Error, with its message and stack redacted', () => {
    const err = new TypeError(`bad ${SECRET}`)
    const out = redactor.redact({ error: err }).error
    expect(out).toBeInstanceOf(TypeError)
    expect(out.message).toBe(`bad ${MASKED_VALUE}`)
    expect(out.stack).not.toContain(SECRET)
    expect(err.message).toContain(SECRET)
  })

  it('walks Maps and Sets, keeping their keys', () => {
    const map = new Map([[SECRET, { title: SECRET }]])
    const out = redactor.redact(map)
    expect([...out.keys()]).toEqual([SECRET])
    expect(out.get(SECRET)).toEqual({ title: MASKED_VALUE })
    expect([...redactor.redact(new Set([SECRET]))]).toEqual([MASKED_VALUE])
  })

  it('leaves binary data alone', () => {
    const bytes = Buffer.from(SECRET)
    expect(redactor.redact({ bytes }).bytes).toBe(bytes)
  })

  it('copies nothing when no value is known and only credentials are covered', () => {
    const credentials = createSecretRedactor([], { authHeaders: true })!
    const frame = {
      rows: Array.from({ length: 5_000 }, (_, i) => ({
        command: 'click',
        args: [`#el-${i}`],
        result: { nested: [i, `text ${i}`] }
      }))
    }
    expect(credentials.redact(frame)).toBe(frame)
  })

  it('copies only the containers on the path to a redacted header', () => {
    const credentials = createSecretRedactor([], { authHeaders: true })!
    const response = { status: 200 }
    const row = {
      requestHeaders: { Authorization: 'Bearer t0ken', Accept: '*/*' },
      response
    }
    const out = credentials.redact(row)
    expect(out.requestHeaders).toEqual({
      Authorization: MASKED_VALUE,
      Accept: '*/*'
    })
    expect(out.response).toBe(response)
  })

  it('keeps every prefix of a typed password, so a field kind, id, name, username or URL scheme survives', () => {
    const typed = createSecretRedactor([], {
      typed: ['password1', 'admin123', 'https://user:pw@example.test']
    })!
    const node = {
      type: 'input',
      props: {
        type: 'password',
        id: 'password',
        name: 'password',
        value: 'admin'
      },
      url: 'http'
    }
    expect(typed.redact(node)).toBe(node)
  })

  it('redacts a cookie string of many spaces in linear time', () => {
    const credentials = createSecretRedactor([], { authHeaders: true })!
    const text = `a=1;${' '.repeat(200_000)}b`
    const started = performance.now()
    expect(credentials.redact({ cookies: text }).cookies).toBe(
      `a=${MASKED_VALUE};${' '.repeat(200_000)}b`
    )
    expect(performance.now() - started).toBeLessThan(1000)
  })

  it('redacts a typed password with special keys pressed between its parts', () => {
    const typed = createSecretRedactor([], { typed: ['SuperSecret'] })!
    const shift = '\uE008'
    expect(
      typed.redact({ args: ['#password', `Super${shift}Secret`] }).args
    ).toEqual(['#password', MASKED_VALUE])
    expect(typed.redact([...`Su${shift}perSecret`])).toEqual([...MASKED_VALUE])
    expect(typed.redactString(`Super${shift}`)).toBe(`Super${shift}`)
  })

  it('matches a secret with keys between it in linear time', () => {
    const typed = createSecretRedactor([], { typed: ['abcdefgh'] })!
    const text = `abcdefg${'\uE000'.repeat(100_000)}x`
    const started = performance.now()
    expect(typed.redactString(text)).toBe(text)
    expect(performance.now() - started).toBeLessThan(1000)
  })

  // Regression: the copy held every screenshot of a session trace that is kept on disk.
  it('copies an accessor as one, redacting its text when it is read', () => {
    const redactor = createSecretRedactor(['hunter2pass'])!
    const reads: string[] = []
    const row = {
      url: 'https://x/?p=hunter2pass',
      get screenshot() {
        reads.push('screenshot')
        return 'aGVsbG8='
      },
      get snapshotText() {
        reads.push('snapshotText')
        return 'typed hunter2pass'
      },
      get pageSource() {
        reads.push('pageSource')
        return '<html/>'
      }
    }
    const out = redactor.redact(row)
    expect(reads).toEqual(['snapshotText', 'pageSource'])
    for (const key of ['screenshot', 'snapshotText', 'pageSource']) {
      expect(Object.getOwnPropertyDescriptor(out, key)?.get).toBeDefined()
    }
    expect({ ...out }).toEqual({
      url: `https://x/?p=${MASKED_VALUE}`,
      screenshot: 'aGVsbG8=',
      snapshotText: `typed ${MASKED_VALUE}`,
      pageSource: '<html/>'
    })
  })

  it('survives a cycle', () => {
    const value: Record<string, unknown> = { text: SECRET }
    value.self = value
    const out = redactor.redact(value)
    expect(out.text).toBe(MASKED_VALUE)
  })
})

describe('isCredentialHeader', () => {
  it('names the credential headers in any case and nothing else', () => {
    for (const name of [
      'Authorization',
      'proxy-authorization',
      'COOKIE',
      'Set-Cookie'
    ]) {
      expect(isCredentialHeader(name)).toBe(true)
    }
    expect(isCredentialHeader('accept')).toBe(false)
    expect(isCredentialHeader('x-cookie-hint')).toBe(false)
  })
})
