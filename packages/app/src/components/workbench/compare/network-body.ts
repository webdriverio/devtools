/** JSON re-indented token by token, so numbers, escapes and repeated keys stay as the server wrote them. */
function indentJson(body: string): string {
  let out = ''
  let depth = 0
  let inString = false
  const newline = () => `\n${'  '.repeat(depth)}`
  for (let i = 0; i < body.length; i++) {
    const char = body[i]
    if (inString) {
      out += char
      if (char === '\\') {
        out += body[++i] ?? ''
      } else if (char === '"') {
        inString = false
      }
    } else if (char === '"') {
      inString = true
      out += char
    } else if (char === '{' || char === '[') {
      const close = char === '{' ? '}' : ']'
      const next = body.slice(i + 1).trimStart()[0]
      if (next === close) {
        out += char + close
        i = body.indexOf(close, i + 1)
      } else {
        depth++
        out += char + newline()
      }
    } else if (char === '}' || char === ']') {
      depth--
      out += newline() + char
    } else if (char === ',') {
      out += char + newline()
    } else if (char === ':') {
      out += ': '
    } else if (!/\s/.test(char)) {
      out += char
    }
  }
  return out
}

/** A body as lines, JSON re-indented so a changed field sits on its own line. */
export function bodyLines(body: string | undefined): string[] | undefined {
  if (body === undefined) {
    return undefined
  }
  let text = body
  try {
    JSON.parse(body)
    text = indentJson(body.trim())
  } catch {
    /* not JSON: shown as recorded */
  }
  return text.split('\n')
}

/** Indexes of the lines in `own` that `other` does not have as often: a diff that needs no alignment, enough to spot a changed field. */
export function changedLines(
  own: readonly string[],
  other: readonly string[]
): Set<number> {
  const left = new Map<string, number>()
  for (const line of other) {
    left.set(line, (left.get(line) ?? 0) + 1)
  }
  const changed = new Set<number>()
  own.forEach((line, index) => {
    const count = left.get(line) ?? 0
    if (count > 0) {
      left.set(line, count - 1)
    } else {
      changed.add(index)
    }
  })
  return changed
}
