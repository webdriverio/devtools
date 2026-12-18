import Fastify from 'fastify'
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
  const PORT = 3000
  const server = Fastify()
  server.get('/', async (request, reply) => {
    const refused = localCallerRefusal(request, PORT)
    return refused ? reply.code(403).send({ error: refused }) : 'ok'
  })

  const ask = (remoteAddress: string, host = `localhost:${PORT}`) =>
    server.inject({ url: '/', remoteAddress, headers: { host } })

  it('answers a local tool', async () => {
    expect((await ask('127.0.0.1')).statusCode).toBe(200)
    expect((await ask('::1')).statusCode).toBe(200)
  })

  it('refuses another machine that names localhost as its Host', async () => {
    const response = await ask('192.168.1.10')
    expect(response.statusCode).toBe(403)
    expect(response.json()).toEqual({
      error: 'Only reachable from this machine'
    })
  })

  it('refuses a Host that is not this machine, as DNS rebinding sends', async () => {
    expect((await ask('127.0.0.1', 'attacker.example:80')).statusCode).toBe(403)
  })
})
