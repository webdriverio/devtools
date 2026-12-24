import os from 'node:os'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { WebSocket } from 'ws'
import {
  PAGE_RESOURCE_API,
  pageResourcePath,
  WS_PATHS
} from '@wdio/devtools-shared'

import { start } from '../src/index.js'
import { TestedSites } from '../src/private-sites.js'
import * as utils from '../src/utils.js'

vi.mock('../src/utils.js', () => ({
  getDevtoolsApp: vi.fn(),
  getCollectorSource: vi.fn()
}))

const FONT = Buffer.from([0x77, 0x4f, 0x46, 0x32, 0xff, 0x00])
const LATIN1 = Buffer.from('i{content:"\u00bb"}', 'latin1')
const agents: (string | undefined)[] = []

/** The site under test: no CORS header on anything, as on the-internet. */
const site: Server = createServer((request, response) => {
  agents.push(request.headers['user-agent'])
  const answer = (type: string, body: string | Buffer, status = 200) =>
    response.writeHead(status, { 'content-type': type }).end(body)
  switch (request.url) {
    case '/css/site.css':
      return answer('text/css', '@font-face{src:url(../f/i.woff2)}')
    case '/moved.css':
      return response.writeHead(302, { location: '/css/site.css' }).end()
    case '/f/i.woff2':
      return answer('application/octet-stream', FONT)
    case '/huge.woff2':
      return answer('font/woff2', Buffer.alloc(11 * 1024 * 1024))
    case '/latin1.css':
      return answer('text/css; charset=iso-8859-1', LATIN1)
    case '/named.css':
      return answer(
        'text/css',
        Buffer.concat([Buffer.from('@charset "iso-8859-1";'), LATIN1])
      )
    case '/odd.css':
      return answer('text/css; charset=no-such-encoding', 'p{}')
    case '/tagged.css':
      return request.headers['if-none-match'] === '"1"'
        ? response.writeHead(304, { etag: '"1"' }).end()
        : response
            .writeHead(200, { 'content-type': 'text/css', etag: '"1"' })
            .end('p{}')
    case '/gone.css':
      return answer('text/css', 'p{}', 404)
    default:
      return answer('text/html', '<script>alert(1)</script>')
  }
})

let server: FastifyInstance
let dashboard = ''
let origin = ''
let run: WebSocket

beforeEach(async () => {
  agents.length = 0
  await new Promise<void>((done) => site.listen(0, '127.0.0.1', done))
  origin = `http://127.0.0.1:${(site.address() as AddressInfo).port}`
  vi.mocked(utils.getDevtoolsApp).mockResolvedValue(os.tmpdir())
  vi.mocked(utils.getCollectorSource).mockResolvedValue('// collector')
  const started = await start({ port: 0 })
  server = started.server
  dashboard = `http://localhost:${started.port}`
  run = await testing(`${origin}/login`)
})

/** A run whose test opened `url`; resolves once the server has read that. */
async function testing(url: string): Promise<WebSocket> {
  const socket = new WebSocket(
    `${dashboard.replace('http', 'ws')}${WS_PATHS.worker}`
  )
  await new Promise((open) => socket.once('open', open))
  const seen = vi.spyOn(TestedSites.prototype, 'note')
  socket.send(JSON.stringify({ scope: 'mutations', data: [{ url }] }))
  await vi.waitFor(() => expect(seen).toHaveBeenCalled())
  seen.mockRestore()
  return socket
}

afterEach(async () => {
  run.terminate()
  await server.close()
  site.closeAllConnections()
  await new Promise((done) => site.close(done))
})

const ask = (path: string, headers: Record<string, string> = {}) =>
  fetch(`${dashboard}${pageResourcePath(`${origin}${path}`)}`, {
    redirect: 'manual',
    headers
  })

describe('a replayed live page\u2019s stylesheets and fonts', () => {
  it('serves a stylesheet whose font is asked for through the server too', async () => {
    const sheet = await ask('/css/site.css', { 'user-agent': 'Browser/1' })
    const css = await sheet.text()

    expect(sheet.status).toBe(200)
    expect(sheet.headers.get('content-type')).toBe('text/css; charset=utf-8')
    expect(sheet.headers.get('x-content-type-options')).toBe('nosniff')
    expect(css).toBe(
      `@font-face{src:url("${pageResourcePath(`${origin}/f/i.woff2`)}")}`
    )
    expect(agents).toEqual(['Browser/1'])

    const font = await fetch(`${dashboard}${css.split('"')[1]}`)
    expect(font.headers.get('content-type')).toBe('font/woff2')
    expect(Buffer.from(await font.arrayBuffer())).toEqual(FONT)
  })

  it('resolves against where a moved stylesheet ended up', async () => {
    expect(await (await ask('/moved.css')).text()).toContain(
      encodeURIComponent(`${origin}/f/i.woff2`)
    )
  })

  it.each(['/login', '/gone.css', '/odd.css', '/huge.woff2'])(
    'sends the page to the site for %s',
    async (path) => {
      const answer = await ask(path)
      expect(answer.status).toBe(302)
      expect(answer.headers.get('location')).toBe(`${origin}${path}`)
      expect(answer.headers.get('cache-control')).toBe('no-store')
    }
  )

  it.each(['/latin1.css', '/named.css'])(
    'keeps the characters of %s, which is not UTF-8',
    async (path) => {
      expect(await (await ask(path)).text()).toContain('content:"\u00bb"')
    }
  )

  it('leaves caching to the site, and passes on that a copy is current', async () => {
    const first = await ask('/tagged.css')
    expect(first.headers.get('etag')).toBe('"1"')
    expect(first.headers.get('cache-control')).toBeNull()

    const again = await ask('/tagged.css', { 'if-none-match': '"1"' })
    expect(again.status).toBe(304)
  })

  it('leaves a site it could not reach to the browser, without asking again', async () => {
    const fetching = vi.spyOn(globalThis, 'fetch')
    const dead = pageResourcePath('http://127.0.0.1:1/a.css')
    const asked = async () =>
      (await fetch(`${dashboard}${dead}`, { redirect: 'manual' })).status

    expect([await asked(), await asked()]).toEqual([302, 302])
    const reads = fetching.mock.calls.filter(
      ([url]) => url === 'http://127.0.0.1:1/a.css'
    )
    expect(reads).toHaveLength(1)
    fetching.mockRestore()
  })

  it('fetches nothing for another web page', async () => {
    const asked = [
      await ask('/css/site.css', { origin: 'http://attacker.example' }),
      await ask('/css/site.css', { 'sec-fetch-site': 'cross-site' })
    ]
    expect(asked.map((answer) => answer.status)).toEqual([302, 302])
    expect(agents).toEqual([])
  })

  // Regression: a public page could have the server ask any address of this machine or its network.
  it('leaves a private address to the browser while the run tests a public site', async () => {
    run.terminate()
    run = await testing('https://93.184.215.14/login')

    const answer = await ask('/css/site.css')
    expect(answer.status).toBe(302)
    expect(answer.headers.get('location')).toBe(`${origin}/css/site.css`)
    expect(agents).toEqual([])
  })

  it.each(['file:///etc/hosts', '/login', ''])(
    'refuses %j, which is no site URL',
    async (url) => {
      const answer = await fetch(`${dashboard}${pageResourcePath(url)}`)
      expect(answer.status).toBe(400)
    }
  )

  it('refuses a request that names no URL', async () => {
    const answer = await fetch(`${dashboard}${PAGE_RESOURCE_API.get}`)
    expect(answer.status).toBe(400)
  })
})
