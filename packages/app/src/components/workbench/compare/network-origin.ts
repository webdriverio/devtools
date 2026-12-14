import {
  ACTION_MAP,
  networkRequestWindow,
  type CommandLog,
  type NetworkRequest
} from '@wdio/devtools-shared'

import type { CompareRun } from './types.js'

/** Second-level labels that are a public suffix of their own (co.uk, com.au). A short list on purpose: a wrong guess only files a request in the other group. */
const SHARED_SECOND_LEVEL = new Set([
  'ac',
  'co',
  'com',
  'edu',
  'gov',
  'net',
  'org'
])

export function hostOf(url: string): string | undefined {
  try {
    return new URL(url).hostname || undefined
  } catch {
    return undefined
  }
}

/** The registrable part of a host, so api.example.com and cdn.example.com are one site. An IP address or a single-label host is its own site. */
export function siteOf(host: string): string {
  const labels = host.split('.')
  if (labels.length < 3 || /^[\d.]+$/.test(host) || host.includes(':')) {
    return host
  }
  const [second, top] = labels.slice(-2)
  const take = top.length === 2 && SHARED_SECOND_LEVEL.has(second) ? 3 : 2
  return labels.slice(-take).join('.')
}

function firstPageHost(
  requests: readonly NetworkRequest[]
): string | undefined {
  const pages = requests
    .filter((row) => row.type === 'document')
    .sort(
      (a, b) => networkRequestWindow(a).start - networkRequestWindow(b).start
    )
  for (const page of pages) {
    const host = hostOf(page.url)
    if (host) {
      return host
    }
  }
  return undefined
}

function firstOpenedHost(commands: readonly CommandLog[]): string | undefined {
  for (const command of commands) {
    const target = command.args?.[0]
    if (
      ACTION_MAP[command.command]?.method === 'navigate' &&
      typeof target === 'string'
    ) {
      const host = hostOf(target)
      if (host) {
        return host
      }
    }
  }
  return undefined
}

/** The site of the page under test: its first page load, else the first URL the test opened. */
export function pageSiteOf(run: CompareRun): string | undefined {
  const host = firstPageHost(run.requests) ?? firstOpenedHost(run.commands)
  return host ? siteOf(host) : undefined
}
