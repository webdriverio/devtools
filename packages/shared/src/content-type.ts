/** Between the values of a header that was sent more than once: `Set-Cookie` cannot be joined with a comma, and no value holds a newline. */
export const SAME_HEADER = '\n'

/** A header's value, its name matched without case, or undefined. */
export function headerValue(
  headers: Record<string, string> | undefined,
  name: string
): string | undefined {
  const lower = name.toLowerCase()
  const key = Object.keys(headers ?? {}).find(
    (key) => key.toLowerCase() === lower
  )
  return key === undefined ? undefined : headers![key]
}

/** The response's `content-type` header, matched without case, or `''`. A fetch/XHR row captured in the page states its mime type only here. */
export function headerContentType(
  headers: Record<string, string> | undefined
): string {
  return headerValue(headers, 'content-type') ?? ''
}
