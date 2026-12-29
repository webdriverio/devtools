// Which elements of a resolved document a selector finds, without a browser. The dashboard's selector tester
// (`packages/app/src/components/browser/selector-match.ts`) asks the same of a real document.

import { selectorQuery, type TestRunnerId } from '@wdio/devtools-shared'
import { selectAll, type Options } from 'css-select'

import { cssProblem } from './css-problem.js'
import { collapsedText, type DomIndex } from './dom-index.js'
import { elementsByXPath } from './dom-xpath.js'
import type { DomElement, DomNode } from './trace-reader-types.js'

type Adapter = NonNullable<Options<DomNode, DomElement>['adapter']>

export type DomMatch =
  | { elements: DomElement[] }
  /** Not something a recorded page can be asked; shown to the user. */
  | { problem: string }

const isElement = (node: DomNode): node is DomElement =>
  typeof node !== 'string'

/** The attribute as written, or in another case: CSS names are read in lower case, and an `<svg>` has a `viewBox`. */
function attributeOf(
  { attributes }: DomElement,
  name: string
): string | undefined {
  return Object.hasOwn(attributes, name)
    ? attributes[name]
    : Object.entries(attributes).find(
        ([written]) => written.toLowerCase() === name
      )?.[1]
}

function findAll(
  test: (element: DomElement) => boolean,
  nodes: readonly DomNode[],
  found: DomElement[] = []
): DomElement[] {
  for (const node of nodes) {
    if (isElement(node)) {
      if (test(node)) {
        found.push(node)
      }
      findAll(test, node.children, found)
    }
  }
  return found
}

function findOne(
  test: (element: DomElement) => boolean,
  nodes: readonly DomNode[]
): DomElement | null {
  for (const node of nodes) {
    if (isElement(node)) {
      const found = test(node) ? node : findOne(test, node.children)
      if (found) {
        return found
      }
    }
  }
  return null
}

const FIELDS = 'button, input, select, textarea, optgroup, option, fieldset'

/** Thrown where the recording does not hold what a selector asks; the message is shown to the user. */
class NotRecorded extends Error {}

const optionValue = ({ textOf }: DomIndex, option: DomElement): string =>
  option.attributes.value ?? collapsedText(textOf(option))

/** The option a select shows as chosen, by the one value the collector records on it as it changes. That names the first of several chosen options, and either of two with the same value. */
function chosenOption(index: DomIndex, select: DomElement, value: string) {
  const [first, second] = findAll(
    (each) => each.tag === 'option' && optionValue(index, each) === value,
    select.children
  )
  if (second || select.attributes.multiple !== undefined) {
    throw new NotRecorded(
      'The recording does not say which options of a list on this page were selected, so :checked cannot be tried on it'
    )
  }
  return first
}

/** Whether an option is the one its select shows: the recorded choice, else as the page was written. Each select is searched once. */
function chosenTest(index: DomIndex): (option: DomElement) => boolean {
  const chosenIn = new Map<DomElement, DomElement | undefined>()
  return (option) => {
    let select = index.parentOf.get(option)
    if (select?.tag === 'optgroup') {
      select = index.parentOf.get(select)
    }
    const value = select?.attributes.value
    if (!select || value === undefined) {
      return option.attributes.selected !== undefined
    }
    if (!chosenIn.has(select)) {
      chosenIn.set(select, chosenOption(index, select, value))
    }
    return chosenIn.get(select) === option
  }
}

/** What a browser means by these; css-select takes them wider, or misses a disabled fieldset. */
const pseudosFor = (index: DomIndex) => ({
  'any-link': ':is(a, area)[href]',
  checked:
    ':is(input:is([type="checkbox" i], [type="radio" i])[checked], option:chosen)',
  chosen: chosenTest(index),
  disabled: `:is(:is(${FIELDS})[disabled], optgroup[disabled] > option, fieldset[disabled] :is(button, input, select, textarea, fieldset):not(fieldset[disabled] > legend:first-of-type *))`,
  enabled: `:is(${FIELDS}):not(:disabled)`
})

function adapterFor({ root, parentOf, textOf }: DomIndex): Adapter {
  const getParent = (node: DomNode) =>
    (isElement(node) && parentOf.get(node)) || null
  return {
    isTag: isElement,
    getName: ({ tag }) => tag.toLowerCase(),
    getChildren: (node) => (isElement(node) ? node.children : []),
    getParent,
    getSiblings: (node) => getParent(node)?.children ?? [root],
    getText: (node) => (isElement(node) ? textOf(node) : node),
    getAttributeValue: attributeOf,
    hasAttrib: (element, name) => attributeOf(element, name) !== undefined,
    existsOne: (test, nodes) => findOne(test, nodes) !== null,
    findAll,
    findOne,
    // Only one element is ever searched from, so none holds another.
    removeSubsets: (nodes) => nodes
  }
}

function elementsByCss(index: DomIndex, selector: string): DomMatch {
  const problem = cssProblem(selector)
  return problem
    ? { problem }
    : {
        // A list, since css-select looks only below a single element.
        elements: selectAll<DomNode, DomElement>(selector, [index.root], {
          adapter: adapterFor(index),
          pseudos: pseudosFor(index)
        })
      }
}

/** Every element `selector` finds in the document, in document order, read as `runner` reads it. */
export function matchDom(
  index: DomIndex,
  selector: string,
  runner?: TestRunnerId
): DomMatch {
  const query = selectorQuery(selector, runner)
  if (query.kind === 'unsupported') {
    return { problem: query.reason }
  }
  try {
    if (query.kind === 'css') {
      return elementsByCss(index, query.value)
    }
    const elements = elementsByXPath(index, query.value)
    return elements
      ? { elements }
      : { problem: 'This XPath selects text or attributes, not elements' }
  } catch (err) {
    return {
      problem:
        err instanceof NotRecorded
          ? err.message
          : `Not a valid ${query.kind === 'xpath' ? 'XPath' : 'CSS selector'}`
    }
  }
}
