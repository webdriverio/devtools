// Why a selector cannot be tried on a recorded page. css-select takes more than a browser does, such as `#1st` and
// jQuery's `:contains`, and a match for one would send a reader to a selector that throws.

import { parse, type Selector } from 'css-what'

const NOT_CSS = 'Not a valid CSS selector'

/** What a browser knows too and a recorded page can answer. */
const PSEUDO_CLASSES = new Set([
  'any-link',
  'checked',
  'disabled',
  'empty',
  'enabled',
  'first-child',
  'first-of-type',
  'has',
  'is',
  'last-child',
  'last-of-type',
  'link',
  'not',
  'nth-child',
  'nth-last-child',
  'nth-last-of-type',
  'nth-of-type',
  'only-child',
  'only-of-type',
  'required',
  'root',
  'scope',
  'where'
])

const COMBINATORS = new Set(['adjacent', 'child', 'descendant', 'sibling'])

const NAME_START = '(?:--|-?[_a-zA-Z\\u0080-\\uffff])'
const NAME = `${NAME_START}[\\w\\u0080-\\uffff-]*`
/** An attribute's value that is neither quoted nor a name, such as `[data-id=5]`. */
const BARE_VALUE = new RegExp(
  `\\[[^\\]=]*=(?!\\s*(?:""|${NAME}\\s*(?:\\s[iIsS]\\s*)?\\]))`
)
/** Outside brackets: an id, class or tag that starts with no letter, or a character CSS has no use for. */
const BAD_NAME = new RegExp(
  `[#.](?!${NAME_START})|(?:^|[\\s>+~,(])\\d|[^\\w\\s\\u0080-\\uffff#.:>+~,()*|-]`
)

function isLoose(selector: string): boolean {
  const bare = selector.replace(/\\[^]/g, '_').replace(/"[^"]*"|'[^']*'/g, '""')
  return (
    BARE_VALUE.test(bare) ||
    BAD_NAME.test(
      bare.replace(/\[[^\]]*\]/g, '').replace(/:nth-[a-z-]+\([^)]*\)/gi, '')
    )
  )
}

function unanswerable(groups: readonly Selector[][]): string | undefined {
  for (const part of groups.flat()) {
    if (part.type === 'attribute' && part.action === 'not') {
      return `[${part.name}!=…] is not CSS: use :not([${part.name}="…"])`
    }
    if (part.type === 'pseudo-element') {
      return `::${part.name} is not an element of the page`
    }
    if (part.type !== 'pseudo') {
      continue
    }
    if (!PSEUDO_CLASSES.has(part.name)) {
      return `:${part.name} cannot be tried on a recorded page`
    }
    const inner = Array.isArray(part.data) && unanswerable(part.data)
    if (inner) {
      return inner
    }
  }
  return undefined
}

/** The reason to show the user; undefined for a selector that a browser takes and a recorded page can answer. */
export function cssProblem(selector: string): string | undefined {
  let groups: Selector[][]
  try {
    groups = parse(selector)
  } catch {
    return NOT_CSS
  }
  const dangles =
    !groups.length ||
    groups.some((parts) =>
      [parts[0], parts[parts.length - 1]].some(
        (part) => !part || COMBINATORS.has(part.type)
      )
    )
  return (
    unanswerable(groups) ?? (dangles || isLoose(selector) ? NOT_CSS : undefined)
  )
}
