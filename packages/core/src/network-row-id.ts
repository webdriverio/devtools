/** The network row a BiDi event belongs to: the request id for its first hop, and the id with the hop's `redirectCount` for each redirect after it, so a redirect chain lists the POST and its 3xx beside the page it led to. A count that is absent or not a positive integer reads as the first hop. Mirrored in the Python adapter's `frames.network_row_id`. */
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
