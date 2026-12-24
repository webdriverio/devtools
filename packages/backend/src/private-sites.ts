// Which addresses the server may fetch from while it reads a replayed page's stylesheets and fonts. The page chooses
// them, so a public page must not reach what only this machine or its network can.

import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'

const PRIVATE = new BlockList()
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16]
] as const) {
  PRIVATE.addSubnet(net, prefix, 'ipv4')
}
for (const [net, prefix] of [
  ['::', 127],
  ['fc00::', 7],
  ['fe80::', 10]
] as const) {
  PRIVATE.addSubnet(net, prefix, 'ipv6')
}

const isPrivateAddress = (address: string): boolean =>
  PRIVATE.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4')

/**
 * Whether a host is this machine or on its network; one that does not resolve is not.
 * shortcut: a host can answer otherwise when it is fetched, pin the address if a hostile DNS server is ever a concern.
 */
async function isPrivateHost(hostname: string): Promise<boolean> {
  const host = hostname.replace(/^\[|\]$/g, '')
  if (isIP(host)) {
    return isPrivateAddress(host)
  }
  const found = await lookup(host, { all: true }).catch(() => [])
  return found.some(({ address }) => isPrivateAddress(address))
}

/** The hosts of the pages a run opened. A run that tests a private site may read private ones; any other may not. */
export class TestedSites {
  #hosts = new Set<string>()

  /** Notes the page each recorded entry names. */
  note(entries: readonly { url?: unknown }[]): void {
    for (const { url } of entries) {
      if (typeof url === 'string' && URL.canParse(url)) {
        const { hostname } = new URL(url)
        if (hostname) {
          this.#hosts.add(hostname)
        }
      }
    }
  }

  clear(): void {
    this.#hosts.clear()
  }

  async mayReach(url: string): Promise<boolean> {
    if (!(await isPrivateHost(new URL(url).hostname))) {
      return true
    }
    const pages = await Promise.all([...this.#hosts].map(isPrivateHost))
    return pages.includes(true)
  }
}
