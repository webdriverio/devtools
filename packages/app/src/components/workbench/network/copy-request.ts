// A captured request as something to run outside the test: a shell command or a fetch call.

import type { NetworkRequest } from '@wdio/devtools-shared'

/** Set by whatever sends the request, so the copy leaves them to it. */
const SENDER_HEADERS = new Set([
  'host',
  'connection',
  'content-length',
  'accept-encoding'
])
const BODILESS = new Set(['', 'GET', 'HEAD', 'OPTIONS'])

function sentHeaders(request: NetworkRequest): [string, string][] {
  return Object.entries(request.requestHeaders ?? request.headers ?? {})
    .filter(
      // HTTP/2 names such as `:authority` are part of the request line.
      ([name]) =>
        !name.startsWith(':') && !SENDER_HEADERS.has(name.toLowerCase())
    )
    .map(([name, value]) => [name, String(value).replace(/[\r\n]+/g, ' ')])
}

/** Single quotes hold everything literally in a shell but themselves; what a page sent must never run. */
const shellQuoted = (text: string) => `'${text.replace(/'/g, "'\\''")}'`

/** Whether this request is of a kind that carries a body the capture did not keep. */
export function lacksBody(request: NetworkRequest): boolean {
  return (
    request.requestBody === undefined &&
    !BODILESS.has((request.method ?? '').toUpperCase())
  )
}

export function asCurl(request: NetworkRequest): string {
  const { method, requestBody, url } = request
  // --data-raw makes it a POST; --globoff keeps [] and {} in the address as they are.
  const impliedMethod = requestBody === undefined ? 'GET' : 'POST'
  return [
    `curl --globoff --url ${shellQuoted(url)}`,
    ...(method && method !== impliedMethod
      ? [method === 'HEAD' ? '--head' : `--request ${shellQuoted(method)}`]
      : []),
    ...sentHeaders(request).map(
      ([name, value]) =>
        `--header ${shellQuoted(value ? `${name}: ${value}` : `${name};`)}`
    ),
    ...(requestBody === undefined
      ? []
      : [`--data-raw ${shellQuoted(requestBody)}`]),
    '--compressed'
  ].join(' \\\n  ')
}

export function asFetch(request: NetworkRequest): string {
  const sent = sentHeaders(request)
  const headers = Object.fromEntries(sent)
  const init = {
    method: request.method || 'GET',
    ...(sent.length ? { headers } : {}),
    // A page's script cannot set the Cookie header, and by itself sends no cookies to another site.
    ...(sent.some(([name]) => name.toLowerCase() === 'cookie')
      ? { credentials: 'include' }
      : {}),
    ...(request.requestBody === undefined ? {} : { body: request.requestBody })
  }
  return `await fetch(${JSON.stringify(request.url)}, ${JSON.stringify(init, null, 2)})`
}
