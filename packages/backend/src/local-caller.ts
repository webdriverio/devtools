import type { FastifyRequest } from 'fastify'
import { LIVE_LOOPBACK_HOSTS } from '@wdio/devtools-shared'

/** Whether a peer address is this machine: 127.0.0.0/8, ::1, or 127.x in IPv4-mapped form. */
export function isLoopbackAddress(address: string | undefined): boolean {
  return (
    address === '::1' ||
    /^(::ffff:)?127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(address ?? '')
  )
}

/**
 * Why a request may not reach the run's data or act on it: a web page sends an
 * Origin, a page reached through DNS rebinding names a Host that is not this
 * machine, and on an all-interfaces bind another machine can connect, naming
 * any Host it likes. Undefined for a local tool, such as an AI client.
 */
export function localCallerRefusal(
  request: FastifyRequest,
  port: number
): string | undefined {
  if (request.headers.origin !== undefined) {
    return 'Not callable from a web page'
  }
  if (!isLoopbackAddress(request.socket.remoteAddress)) {
    return 'Only reachable from this machine'
  }
  const allowed = LIVE_LOOPBACK_HOSTS.map((host) => `${host}:${port}`)
  return allowed.includes(request.headers.host ?? '')
    ? undefined
    : 'Only reachable as localhost'
}
