/** The response's `content-type` header, matched without case, or `''`. A fetch/XHR row captured in the page states its mime type only here. */
export function headerContentType(
  headers: Record<string, string> | undefined
): string {
  const name = Object.keys(headers ?? {}).find(
    (key) => key.toLowerCase() === 'content-type'
  )
  return name ? headers![name] : ''
}
