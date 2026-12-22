import { describe, expect, it } from 'vitest'

import { isLoopbackAddress, localCallerRefusal } from '../src/local-caller.js'

describe('isLoopbackAddress', () => {
  it('takes this machine in IPv4, IPv6 and IPv4-mapped form', () => {
    expect(isLoopbackAddress('127.0.0.1')).toBe(true)
    expect(isLoopbackAddress('127.8.9.10')).toBe(true)
    expect(isLoopbackAddress('::1')).toBe(true)
    expect(isLoopbackAddress('::ffff:127.0.0.1')).toBe(true)
  })

  it('refuses any other machine, and an unknown address', () => {
    expect(isLoopbackAddress('192.168.1.10')).toBe(false)
    expect(isLoopbackAddress('::ffff:10.0.0.5')).toBe(false)
    expect(isLoopbackAddress('1270.0.0.1')).toBe(false)
    expect(isLoopbackAddress(undefined)).toBe(false)
  })
})

describe('localCallerRefusal', () => {
  const ask = ({
    remoteAddress = '127.0.0.1',
    localAddress = '127.0.0.1',
    host = 'localhost:3000',
    origin,
    hostname = 'localhost'
  }: {
    remoteAddress?: string
    localAddress?: string
    host?: string
    origin?: string
    hostname?: string
  }) =>
    localCallerRefusal(
      {
        socket: { remoteAddress, localAddress },
        headers: { host, ...(origin ? { origin } : {}) }
      },
      hostname
    )

  it('answers a local tool, which sends no Origin', () => {
    expect(ask({})).toBeUndefined()
    expect(ask({ remoteAddress: '::1', host: '[::1]:3000' })).toBeUndefined()
    expect(ask({ host: '127.0.0.1:3000' })).toBeUndefined()
  })

  it('answers the dashboard this backend serves, which sends its own origin', () => {
    expect(ask({ origin: 'http://localhost:3000' })).toBeUndefined()
    expect(
      ask({ host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' })
    ).toBeUndefined()
  })

  it('refuses a page served from another origin', () => {
    expect(ask({ origin: 'http://attacker.example' })).toBe(
      'Not callable from another web page'
    )
    expect(ask({ origin: 'http://localhost:5173' })).toBe(
      'Not callable from another web page'
    )
    expect(ask({ origin: 'null' })).toBe('Not callable from another web page')
  })

  it('refuses a Host that is not this machine, as DNS rebinding sends', () => {
    expect(
      ask({
        host: 'attacker.example:3000',
        origin: 'http://attacker.example:3000'
      })
    ).toBe('Only reachable as localhost')
    expect(ask({ host: 'attacker.example:3000' })).toBe(
      'Only reachable as localhost'
    )
  })

  it('refuses another machine that names localhost as its Host', () => {
    expect(
      ask({ remoteAddress: '192.168.1.10', localAddress: '192.168.1.5' })
    ).toBe('Only reachable from this machine')
  })

  it('refuses a connection whose peer is unknown', () => {
    expect(
      localCallerRefusal(
        { socket: {}, headers: { host: 'localhost:3000' } },
        'localhost'
      )
    ).toBe('Only reachable from this machine')
  })

  it('answers this machine through the address the backend was bound to', () => {
    expect(
      ask({
        remoteAddress: '192.168.1.5',
        localAddress: '192.168.1.5',
        host: '192.168.1.5:3000',
        origin: 'http://192.168.1.5:3000',
        hostname: '192.168.1.5'
      })
    ).toBeUndefined()
    expect(ask({ host: '0.0.0.0:3000', hostname: '0.0.0.0' })).toBeUndefined()
    expect(ask({ host: '[::]:3000', hostname: '::' })).toBeUndefined()
  })
})
