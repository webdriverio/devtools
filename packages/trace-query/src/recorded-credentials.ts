import { isCredentialHeader, type NetworkRequest } from '@wdio/devtools-shared'
import { MIN_CREDENTIAL_CHARS } from './constants.js'

// A value of letters alone, like `accepted` or `undefined`, is a word, not a credential.
function isCredential(value: string): boolean {
  return value.length >= MIN_CREDENTIAL_CHARS && /[^A-Za-z]/.test(value)
}

// Cookies a Set-Cookie list joins with commas start a new `name=` pair; a comma inside an Expires date does not.
const SET_COOKIE_SEPARATOR = /\n|,\s*(?=[^;,=\s]+=)/

function cookieValues(header: string, setCookie: boolean): string[] {
  const pairs = setCookie
    ? header.split(SET_COOKIE_SEPARATOR).map((cookie) => cookie.split(';')[0]!)
    : header.split(/[;\n]/)
  return pairs.flatMap((pair) => {
    const value = pair.slice(pair.indexOf('=') + 1).trim()
    const unquoted = value.replace(/^"(.*)"$/, '$1')
    return unquoted === value ? [value] : [value, unquoted]
  })
}

function decodedBasic(token: string): string[] {
  try {
    const decoded = atob(token)
    return [decoded, decoded.slice(decoded.indexOf(':') + 1)]
  } catch {
    return []
  }
}

function authorizationValues(value: string): string[] {
  const space = value.indexOf(' ')
  if (space === -1) {
    return [value].filter(isCredential)
  }
  // The token alone shows too, without its scheme, in titles and messages.
  const token = value.slice(space + 1).trim()
  const basic = /^basic$/i.test(value.slice(0, space))
  // A Basic password is a password even of letters alone; only the length floor applies to it.
  const decoded = basic ? decodedBasic(token) : []
  return [
    ...[value, token].filter(isCredential),
    ...decoded.filter((each) => each.length >= MIN_CREDENTIAL_CHARS)
  ]
}

function credentialsIn(name: string, value: string): string[] {
  const lower = name.toLowerCase()
  return lower === 'cookie' || lower === 'set-cookie'
    ? cookieValues(value, lower === 'set-cookie').filter(isCredential)
    : authorizationValues(value)
}

/** The credentials the trace recorded in its requests' and responses' credential headers, so a query masks them in every other text too. */
export function recordedCredentials(
  requests: readonly NetworkRequest[] | undefined
): string[] {
  const found = new Set<string>()
  for (const request of requests ?? []) {
    for (const headers of [
      request.requestHeaders,
      request.responseHeaders,
      request.response?.headers
    ]) {
      for (const [name, value] of Object.entries(headers ?? {})) {
        if (typeof value === 'string' && isCredentialHeader(name)) {
          credentialsIn(name, value).forEach((each) => found.add(each))
        }
      }
    }
  }
  return [...found]
}
