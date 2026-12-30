/** The network row a BiDi event belongs to: the request id for its first hop, and the id with the hop's `redirectCount` for each redirect after it, so a redirect chain lists the POST and its 3xx beside the page it led to. A count that is absent or not a positive integer reads as the first hop. Mirrored in Selenium for Python's `frames.network_row_id`. */
export function networkRowId(
  requestId: string,
  redirectCount: unknown
): string {
  return typeof redirectCount === 'number' &&
    Number.isInteger(redirectCount) &&
    redirectCount > 0
    ? `${requestId}#${redirectCount}`
    : requestId
}

/** The row id of the hop a BiDi network event names, or undefined when the event names no request. */
export function hopRowId(event: unknown): string | undefined {
  const shape = event as
    | { request?: { request?: unknown }; id?: unknown; redirectCount?: unknown }
    | undefined
  const requestId = String(shape?.request?.request ?? shape?.id ?? '')
  return requestId ? networkRowId(requestId, shape?.redirectCount) : undefined
}
