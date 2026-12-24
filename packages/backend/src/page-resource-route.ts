import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import {
  PAGE_RESOURCE_API,
  pageResourceKind,
  pageResourceMimeType,
  passThroughCss,
  siteUrl
} from '@wdio/devtools-shared'

import { localCallerRefusal } from './local-caller.js'
import type { TestedSites } from './private-sites.js'

// Its own budget: a replay asks for every stylesheet and font of a page each time it draws one anew.
const PAGE_RESOURCE_RATE_LIMIT = {
  config: { rateLimit: { max: 3000, timeWindow: '1 minute' } }
}
const FETCH_TIMEOUT_MS = 5000
const MAX_REDIRECTS = 5
/** How long a site this machine could not reach is left to the browser, which may have a proxy; a redraw would otherwise wait out the timeout again. */
const UNREACHABLE_MS = 60_000
const unreachable = new Map<string, number>()
/** How the site has its file cached and revalidated, which the browser goes on doing as in a direct load. */
const CACHE_HEADERS = [
  'cache-control',
  'expires',
  'pragma',
  'etag',
  'last-modified',
  'date',
  'age'
]
/** What the browser asks with: a font service picks the format by the user agent. */
const ASKED_HEADERS = ['user-agent', 'if-none-match', 'if-modified-since']
/** Above a trace's cap, since nothing is stored: a full icon font is a few megabytes. */
const MAX_BYTES = 10 * 1024 * 1024

interface PageResourceAnswer {
  status: number
  headers: Record<string, string>
  body?: string | Buffer
}

function pickHeaders(
  names: readonly string[],
  read: (name: string) => unknown
): Record<string, string> {
  const picked: Record<string, string> = {}
  for (const name of names) {
    const value = read(name)
    if (typeof value === 'string') {
      picked[name] = value
    }
  }
  return picked
}

const BOMS: [string, number[]][] = [
  ['utf-8', [0xef, 0xbb, 0xbf]],
  ['utf-16be', [0xfe, 0xff]],
  ['utf-16le', [0xff, 0xfe]]
]

/** A stylesheet's text in the encoding a browser would pick; throws for one Node does not know. */
function sheetText(body: Buffer, contentType: string | null): string {
  const encoding =
    BOMS.find(([, bom]) => bom.every((byte, i) => body[i] === byte))?.[0] ??
    /charset=["']?([^"';\s]+)/i.exec(contentType ?? '')?.[1] ??
    /^@charset "([^"]+)";/.exec(body.toString('latin1', 0, 1024))?.[1] ??
    'utf-8'
  return new TextDecoder(encoding).decode(body)
}

/** A body up to `MAX_BYTES`; undefined past it, with the rest left unread. */
async function limitedBody(response: Response): Promise<Buffer | undefined> {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength
    if (size > MAX_BYTES) {
      return undefined
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

/** The site's answer, or undefined when this machine cannot reach the site or the run may not have it do so. */
async function askSite(
  url: string,
  asked: Record<string, string>,
  sites: TestedSites
): Promise<Response | undefined> {
  if (!(await sites.mayReach(url))) {
    return undefined
  }
  const { origin } = new URL(url)
  if ((unreachable.get(origin) ?? 0) > Date.now()) {
    return undefined
  }
  try {
    const response = await fetch(url, {
      headers: asked,
      // Followed by `askFollowing`, which looks at where each one leads first.
      redirect: 'manual',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    })
    unreachable.delete(origin)
    return response
  } catch {
    unreachable.set(origin, Date.now() + UNREACHABLE_MS)
    return undefined
  }
}

async function askFollowing(
  url: string,
  asked: Record<string, string>,
  sites: TestedSites
): Promise<Response | undefined> {
  let next = url
  for (let hops = 0; hops <= MAX_REDIRECTS; hops++) {
    const response = await askSite(next, asked, sites)
    const location = response?.headers.get('location')
    if (!response || !location || Math.floor(response.status / 100) !== 3) {
      return response
    }
    await response.body?.cancel()
    const target = siteUrl(location, next)
    if (!target) {
      return undefined
    }
    next = target
  }
  return undefined
}

/** The site's stylesheet or font, or its word that the browser's copy is current; undefined for any other answer. */
async function readPageResource(
  url: string,
  asked: Record<string, string>,
  sites: TestedSites
): Promise<PageResourceAnswer | undefined> {
  const response = await askFollowing(url, asked, sites)
  if (!response) {
    return undefined
  }
  const headers = pickHeaders(CACHE_HEADERS, (name) =>
    response.headers.get(name)
  )
  if (response.status === 304) {
    return { status: 304, headers }
  }
  const finalUrl = response.url || url
  const contentType = response.headers.get('content-type')
  const kind = response.ok ? pageResourceKind(finalUrl, contentType) : undefined
  const body = kind && (await limitedBody(response))
  if (!kind || !body) {
    await response.body?.cancel().catch(() => {})
    return undefined
  }
  const isSheet = kind === 'stylesheet'
  headers['content-type'] = isSheet
    ? 'text/css; charset=utf-8'
    : pageResourceMimeType(finalUrl, kind, contentType)
  return {
    status: 200,
    headers,
    body: isSheet
      ? passThroughCss(sheetText(body, contentType), finalUrl)
      : body
  }
}

/** Only the dashboard, on this machine, has the server fetch for it. A link another site puts on its page sends no Origin, but the browser says where it comes from. */
function mayFetch(request: FastifyRequest, hostname: string): boolean {
  const site = request.headers['sec-fetch-site']
  return (
    localCallerRefusal(request, hostname) === undefined &&
    (site === undefined || site === 'same-origin')
  )
}

/**
 * `PAGE_RESOURCE_API.get`: a replayed live page's stylesheet or font, read by
 * the server because a browser refuses a font of another site without CORS
 * headers. Whatever it does not answer is redirected to the site, which is
 * where the page would have read it.
 */
export function registerPageResourceRoute(
  server: FastifyInstance,
  hostname: string,
  sites: TestedSites
): void {
  server.get(
    PAGE_RESOURCE_API.get,
    PAGE_RESOURCE_RATE_LIMIT,
    async (
      request: FastifyRequest<{ Querystring: { url?: unknown } }>,
      reply: FastifyReply
    ) => {
      const asked = request.query.url
      const url =
        typeof asked === 'string' ? siteUrl(asked, 'about:blank') : undefined
      if (!url) {
        return reply.code(400).send({ error: 'Not an http(s) URL' })
      }
      const answer = mayFetch(request, hostname)
        ? await readPageResource(
            url,
            pickHeaders(ASKED_HEADERS, (name) => request.headers[name]),
            sites
          ).catch(() => undefined)
        : undefined
      if (!answer) {
        return reply.header('cache-control', 'no-store').redirect(url)
      }
      return reply
        .code(answer.status)
        .headers(answer.headers)
        .header('x-content-type-options', 'nosniff')
        .send(answer.body)
    }
  )
}
