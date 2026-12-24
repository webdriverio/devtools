import type { FastifyReply, FastifyRequest } from 'fastify'
import { LIVE_LOOPBACK_HOSTS } from '@wdio/devtools-shared'

/** Whether a peer address is this machine: 127.0.0.0/8, ::1, or 127.x in IPv4-mapped form. */
export function isLoopbackAddress(address: string | undefined): boolean {
  return (
    address === '::1' ||
    /^(::ffff:)?127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(address ?? '')
  )
}

/** The host name of a `Host` header or a bound hostname, as a URL spells it; undefined when it is not one. */
function hostNameOf(authority: string): string | undefined {
  try {
    return new URL(`http://${authority}`).hostname
  } catch {
    return undefined
  }
}

type LocalCallerRequest = Pick<FastifyRequest, 'headers'> & {
  socket: { remoteAddress?: string; localAddress?: string }
}

/**
 * Why a request may not act on this machine: on an all-interfaces bind another
 * machine can connect, a page reached through DNS rebinding names a Host that
 * is not this machine, and any other web page sends its own Origin. Undefined
 * for an adapter, a local tool, or the dashboard this backend serves.
 */
export function localCallerRefusal(
  request: LocalCallerRequest,
  hostname: string
): string | undefined {
  const { remoteAddress, localAddress } = request.socket
  // A connection to the bound address from this machine comes from that same address.
  const thisMachine =
    isLoopbackAddress(remoteAddress) ||
    (remoteAddress !== undefined && remoteAddress === localAddress)
  if (!thisMachine) {
    return 'Only reachable from this machine'
  }
  const host = request.headers.host ?? ''
  const bound = hostNameOf(hostname.includes(':') ? `[${hostname}]` : hostname)
  const allowed: (string | undefined)[] = [...LIVE_LOOPBACK_HOSTS, bound]
  if (!allowed.includes(hostNameOf(host) ?? '')) {
    return 'Only reachable as localhost'
  }
  const { origin } = request.headers
  return origin === undefined || origin === `http://${host}`
    ? undefined
    : 'Not callable from another web page'
}

/** An `onRequest` hook that answers 403, before the body is read, to a caller `localCallerRefusal` refuses on one of `routes`. */
export function onlyLocalCallers(hostname: string, routes: readonly string[]) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    if (!routes.includes(request.routeOptions.url ?? '')) {
      return
    }
    const refused = localCallerRefusal(request, hostname)
    if (refused) {
      return reply.code(403).send({ error: refused })
    }
  }
}
