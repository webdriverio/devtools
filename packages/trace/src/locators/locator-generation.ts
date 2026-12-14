/**
 * Locator strategy generation for mobile elements
 */

import type {
  JSONElement,
  LocatorStrategy,
  LocatorContext,
  UniquenessResult,
  XMLNode,
  XMLDocument
} from './types.js'
import type { Element as XMLElement } from '@xmldom/xmldom'
import {
  checkXPathUniqueness,
  evaluateXPath,
  isAttributeUnique
} from './xml-parsing.js'
import { isUiAutomatorDriver } from './element-filter.js'

/**
 * Check if a string value is valid for use in a locator
 */
function isValidValue(value: string | undefined): value is string {
  return (
    value !== undefined &&
    value !== null &&
    value !== 'null' &&
    value.trim() !== ''
  )
}

/**
 * Escape special characters in text for use in selectors
 */
export function escapeText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')
}

/**
 * Escape value for use in XPath expressions
 */
function escapeXPathValue(value: string): string {
  if (!value.includes("'")) {
    return `'${value}'`
  }
  if (!value.includes('"')) {
    return `"${value}"`
  }
  const parts: string[] = []
  let current = ''
  for (const char of value) {
    if (char === "'") {
      if (current) {
        parts.push(`'${current}'`)
      }
      parts.push('"\'"')
      current = ''
    } else {
      current += char
    }
  }
  if (current) {
    parts.push(`'${current}'`)
  }
  return `concat(${parts.join(',')})`
}

/**
 * Wrap non-unique XPath with index
 */
function generateIndexedXPath(baseXPath: string, index: number): string {
  return `(${baseXPath})[${index}]`
}

/**
 * Add .instance(n) for UiAutomator (0-based)
 */
function generateIndexedUiAutomator(
  baseSelector: string,
  index: number
): string {
  return `${baseSelector}.instance(${index - 1})`
}

/**
 * Check uniqueness, falling back to regex if no DOM available
 */
function checkUniqueness(
  ctx: LocatorContext,
  xpath: string,
  targetNode?: XMLNode
): UniquenessResult {
  if (ctx.parsedDOM) {
    return checkXPathUniqueness(ctx.parsedDOM, xpath, targetNode)
  }

  // Bounded quantifiers ({1,200} for attr names, {1,2000} for values) prevent
  // polynomial-time backtracking on near-misses like `//[@<` repeated — CodeQL's
  // js/polynomial-redos query flagged the unbounded form. The bounds are well
  // above any realistic XPath attribute name/value length.
  const match = xpath.match(
    /\/\/\*\[@([^=]{1,200})=(?:"([^"]{1,2000})"|'([^']{1,2000})')\]/
  )
  if (match) {
    const [, attr, doubleQuoted, singleQuoted] = match
    const value = doubleQuoted ?? singleQuoted!
    return { isUnique: isAttributeUnique(ctx.sourceXML, attr, value) }
  }
  return { isUnique: false }
}

/**
 * Get sibling index (1-based) among same-tag siblings
 */
function getSiblingIndex(element: XMLElement): number {
  const parent = element.parentNode
  if (!parent) {
    return 1
  }

  const tagName = element.nodeName
  let index = 0

  for (let i = 0; i < parent.childNodes.length; i++) {
    const child = parent.childNodes.item(i)
    if (child?.nodeType === 1 && child.nodeName === tagName) {
      index++
      if (child === element) {
        return index
      }
    }
  }

  return 1
}

/**
 * Count siblings with same tag name
 */
function countSiblings(element: XMLElement): number {
  const parent = element.parentNode
  if (!parent) {
    return 1
  }

  const tagName = element.nodeName
  let count = 0

  for (let i = 0; i < parent.childNodes.length; i++) {
    const child = parent.childNodes.item(i)
    if (child?.nodeType === 1 && child.nodeName === tagName) {
      count++
    }
  }

  return count
}

/**
 * Find unique attribute for element in XPath format
 */
function findUniqueAttribute(
  element: XMLElement,
  ctx: LocatorContext
): string | null {
  const attrs = ctx.isAndroid
    ? ['resource-id', 'content-desc', 'text']
    : ['name', 'label', 'value']

  for (const attr of attrs) {
    const value = element.getAttribute(attr)
    if (value && value.trim()) {
      const xpath = `//*[@${attr}=${escapeXPathValue(value)}]`
      const result = ctx.parsedDOM
        ? checkXPathUniqueness(ctx.parsedDOM, xpath)
        : { isUnique: isAttributeUnique(ctx.sourceXML, attr, value) }

      if (result.isUnique) {
        return `@${attr}=${escapeXPathValue(value)}`
      }
    }
  }

  return null
}

/**
 * Build hierarchical XPath by traversing up the DOM tree
 */
function buildHierarchicalXPath(
  ctx: LocatorContext,
  element: XMLElement,
  maxDepth: number = 3
): string | null {
  if (!ctx.parsedDOM) {
    return null
  }

  const pathParts: string[] = []
  let current: XMLElement | null = element
  let depth = 0

  while (current && depth < maxDepth) {
    const tagName = current.nodeName
    const uniqueAttr = findUniqueAttribute(current, ctx)

    if (uniqueAttr) {
      pathParts.unshift(`//${tagName}[${uniqueAttr}]`)
      break
    } else {
      const siblingIndex = getSiblingIndex(current)
      const siblingCount = countSiblings(current)

      if (siblingCount > 1) {
        pathParts.unshift(`${tagName}[${siblingIndex}]`)
      } else {
        pathParts.unshift(tagName)
      }
    }

    const parent = current.parentNode as XMLElement | null
    current = parent && parent.nodeType === 1 ? parent : null
    depth++
  }

  if (pathParts.length === 0) {
    return null
  }

  let result = pathParts[0]
  for (let i = 1; i < pathParts.length; i++) {
    result += '/' + pathParts[i]
  }

  if (!result.startsWith('//')) {
    result = '//' + result
  }

  return result
}

/**
 * Add XPath locator with uniqueness checking and fallbacks
 */
function addXPathLocator(
  results: [LocatorStrategy, string][],
  xpath: string,
  ctx: LocatorContext,
  targetNode?: XMLNode
): void {
  const uniqueness = checkUniqueness(ctx, xpath, targetNode)
  if (uniqueness.isUnique) {
    results.push(['xpath', xpath])
  } else if (uniqueness.index) {
    results.push(['xpath', generateIndexedXPath(xpath, uniqueness.index)])
  } else {
    if (targetNode && ctx.parsedDOM) {
      // @xmldom/xmldom 0.9+ XMLNode doesn't satisfy global Node; safe at runtime
      const hierarchical = buildHierarchicalXPath(
        ctx,
        targetNode as unknown as XMLElement
      )
      if (hierarchical) {
        results.push(['xpath', hierarchical])
      }
    }
    results.push(['xpath', xpath])
  }
}

/**
 * Check if element is within UiAutomator scope
 */
function isInUiAutomatorScope(
  element: JSONElement,
  doc: XMLDocument | null
): boolean {
  if (!doc) {
    return true
  }

  const hierarchyNodes = evaluateXPath(doc, '/hierarchy/*')
  if (hierarchyNodes.length === 0) {
    return true
  }

  const lastIndex = hierarchyNodes.length
  const pathParts = element.path.split('.')
  if (pathParts.length === 0 || pathParts[0] === '') {
    return true
  }

  const firstIndex = parseInt(pathParts[0], 10)
  return firstIndex === lastIndex - 1
}

/**
 * Build Android UiAutomator selector with multiple attributes
 */
function buildUiAutomatorSelector(element: JSONElement): string | null {
  const attrs = element.attributes
  const parts: string[] = []

  if (isValidValue(attrs['resource-id'])) {
    parts.push(`resourceId("${attrs['resource-id']}")`)
  }
  if (isValidValue(attrs.text) && attrs.text!.length < 100) {
    parts.push(`text("${escapeText(attrs.text!)}")`)
  }
  if (isValidValue(attrs['content-desc'])) {
    parts.push(`description("${attrs['content-desc']}")`)
  }
  if (isValidValue(attrs.class)) {
    parts.push(`className("${attrs.class}")`)
  }

  if (parts.length === 0) {
    return null
  }

  return `android=new UiSelector().${parts.join('.')}`
}

/**
 * Build iOS predicate string with multiple conditions
 */
function buildPredicateString(element: JSONElement): string | null {
  const attrs = element.attributes
  const conditions: string[] = []

  if (isValidValue(attrs.name)) {
    conditions.push(`name == "${escapeText(attrs.name!)}"`)
  }
  if (isValidValue(attrs.label)) {
    conditions.push(`label == "${escapeText(attrs.label!)}"`)
  }
  if (isValidValue(attrs.value)) {
    conditions.push(`value == "${escapeText(attrs.value!)}"`)
  }
  if (attrs.visible === 'true') {
    conditions.push('visible == 1')
  }
  if (attrs.enabled === 'true') {
    conditions.push('enabled == 1')
  }

  if (conditions.length === 0) {
    return null
  }

  return `-ios predicate string:${conditions.join(' AND ')}`
}

/**
 * Build iOS class chain selector
 */
function buildClassChain(element: JSONElement): string | null {
  const attrs = element.attributes
  const tagName = element.tagName

  if (!tagName.startsWith('XCUI')) {
    return null
  }

  let selector = `**/${tagName}`

  if (isValidValue(attrs.label)) {
    selector += `[\`label == "${escapeText(attrs.label!)}"\`]`
  } else if (isValidValue(attrs.name)) {
    selector += `[\`name == "${escapeText(attrs.name!)}"\`]`
  }

  return `-ios class chain:${selector}`
}

/**
 * Build XPath for element with unique identification
 */
function buildXPath(
  element: JSONElement,
  _sourceXML: string,
  isAndroid: boolean
): string | null {
  const attrs = element.attributes
  const tagName = element.tagName
  const conditions: string[] = []

  if (isAndroid) {
    if (isValidValue(attrs['resource-id'])) {
      conditions.push(`@resource-id=${escapeXPathValue(attrs['resource-id']!)}`)
    }
    if (isValidValue(attrs['content-desc'])) {
      conditions.push(
        `@content-desc=${escapeXPathValue(attrs['content-desc']!)}`
      )
    }
    if (isValidValue(attrs.text) && attrs.text!.length < 100) {
      conditions.push(`@text=${escapeXPathValue(attrs.text!)}`)
    }
  } else {
    if (isValidValue(attrs.name)) {
      conditions.push(`@name=${escapeXPathValue(attrs.name!)}`)
    }
    if (isValidValue(attrs.label)) {
      conditions.push(`@label=${escapeXPathValue(attrs.label!)}`)
    }
    if (isValidValue(attrs.value)) {
      conditions.push(`@value=${escapeXPathValue(attrs.value!)}`)
    }
  }

  if (conditions.length === 0) {
    return `//${tagName}`
  }

  return `//${tagName}[${conditions.join(' and ')}]`
}

/**
 * Get simple locators based on single attributes
 */
function getSimpleSuggestedLocators(
  element: JSONElement,
  ctx: LocatorContext,
  isAndroid: boolean,
  inUiAutomatorScope: boolean,
  targetNode?: XMLNode
): [LocatorStrategy, string][] {
  const results: [LocatorStrategy, string][] = []
  const attrs = element.attributes

  if (isAndroid) {
    // Resource ID
    const resourceId = attrs['resource-id']
    if (isValidValue(resourceId)) {
      const xpath = `//*[@resource-id=${escapeXPathValue(resourceId)}]`
      const uniqueness = checkUniqueness(ctx, xpath, targetNode)

      if (uniqueness.isUnique && inUiAutomatorScope) {
        results.push([
          'id',
          `android=new UiSelector().resourceId("${resourceId}")`
        ])
      } else if (uniqueness.index && inUiAutomatorScope) {
        const base = `android=new UiSelector().resourceId("${resourceId}")`
        results.push(['id', generateIndexedUiAutomator(base, uniqueness.index)])
      }
    }

    // Content Description
    const contentDesc = attrs['content-desc']
    if (isValidValue(contentDesc)) {
      const xpath = `//*[@content-desc=${escapeXPathValue(contentDesc)}]`
      const uniqueness = checkUniqueness(ctx, xpath, targetNode)

      if (uniqueness.isUnique) {
        results.push(['accessibility-id', `~${contentDesc}`])
      }
    }

    // Text
    const text = attrs.text
    if (isValidValue(text) && text.length < 100) {
      const xpath = `//*[@text=${escapeXPathValue(text)}]`
      const uniqueness = checkUniqueness(ctx, xpath, targetNode)

      if (uniqueness.isUnique && inUiAutomatorScope) {
        results.push([
          'text',
          `android=new UiSelector().text("${escapeText(text)}")`
        ])
      } else if (uniqueness.index && inUiAutomatorScope) {
        const base = `android=new UiSelector().text("${escapeText(text)}")`
        results.push([
          'text',
          generateIndexedUiAutomator(base, uniqueness.index)
        ])
      }
    }
  } else {
    // iOS: Accessibility ID (name)
    const name = attrs.name
    if (isValidValue(name)) {
      const xpath = `//*[@name=${escapeXPathValue(name)}]`
      const uniqueness = checkUniqueness(ctx, xpath, targetNode)

      if (uniqueness.isUnique) {
        results.push(['accessibility-id', `~${name}`])
      }
    }

    // iOS: Label
    const label = attrs.label
    if (isValidValue(label) && label !== attrs.name) {
      const xpath = `//*[@label=${escapeXPathValue(label)}]`
      const uniqueness = checkUniqueness(ctx, xpath, targetNode)

      if (uniqueness.isUnique) {
        results.push([
          'predicate-string',
          `-ios predicate string:label == "${escapeText(label)}"`
        ])
      }
    }

    // iOS: Value
    const value = attrs.value
    if (isValidValue(value)) {
      const xpath = `//*[@value=${escapeXPathValue(value)}]`
      const uniqueness = checkUniqueness(ctx, xpath, targetNode)

      if (uniqueness.isUnique) {
        results.push([
          'predicate-string',
          `-ios predicate string:value == "${escapeText(value)}"`
        ])
      }
    }
  }

  return results
}

/**
 * Get complex locators (combinations, XPath, etc.)
 */
function getComplexSuggestedLocators(
  element: JSONElement,
  ctx: LocatorContext,
  isAndroid: boolean,
  inUiAutomatorScope: boolean,
  targetNode?: XMLNode
): [LocatorStrategy, string][] {
  const results: [LocatorStrategy, string][] = []

  if (isAndroid) {
    if (inUiAutomatorScope) {
      const uiAutomator = buildUiAutomatorSelector(element)
      if (uiAutomator) {
        results.push(['uiautomator', uiAutomator])
      }
    }

    const xpath = buildXPath(element, ctx.sourceXML, true)
    if (xpath) {
      addXPathLocator(results, xpath, ctx, targetNode)
    }

    if (inUiAutomatorScope && isValidValue(element.attributes.class)) {
      results.push([
        'class-name',
        `android=new UiSelector().className("${element.attributes.class}")`
      ])
    }
  } else {
    const predicate = buildPredicateString(element)
    if (predicate) {
      results.push(['predicate-string', predicate])
    }

    const classChain = buildClassChain(element)
    if (classChain) {
      results.push(['class-chain', classChain])
    }

    const xpath = buildXPath(element, ctx.sourceXML, false)
    if (xpath) {
      addXPathLocator(results, xpath, ctx, targetNode)
    }

    const type = element.tagName
    if (type.startsWith('XCUIElementType')) {
      results.push(['class-name', `-ios class chain:**/${type}`])
    }
  }

  return results
}

/**
 * Get all suggested locators for an element
 */
export function getSuggestedLocators(
  element: JSONElement,
  sourceXML: string,
  automationName: string,
  ctx?: LocatorContext,
  targetNode?: XMLNode
): [LocatorStrategy, string][] {
  const isAndroid = isUiAutomatorDriver(automationName)
  const locatorCtx = ctx ?? { sourceXML, parsedDOM: null, isAndroid }

  const inUiAutomatorScope = locatorCtx.isAndroid
    ? isInUiAutomatorScope(element, locatorCtx.parsedDOM)
    : true

  const simpleLocators = getSimpleSuggestedLocators(
    element,
    locatorCtx,
    isAndroid,
    inUiAutomatorScope,
    targetNode
  )
  const complexLocators = getComplexSuggestedLocators(
    element,
    locatorCtx,
    isAndroid,
    inUiAutomatorScope,
    targetNode
  )

  const seen = new Set<string>()
  const results: [LocatorStrategy, string][] = []

  for (const locator of [...simpleLocators, ...complexLocators]) {
    if (!seen.has(locator[1])) {
      seen.add(locator[1])
      results.push(locator)
    }
  }

  return results
}

/**
 * Get the best (first priority) locator for an element
 */
export function getBestLocator(
  element: JSONElement,
  sourceXML: string,
  automationName: string
): string | null {
  const locators = getSuggestedLocators(element, sourceXML, automationName)
  return locators.length > 0 ? locators[0][1] : null
}

/**
 * Convert locator array to object format
 */
export function locatorsToObject(
  locators: [LocatorStrategy, string][]
): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [strategy, value] of locators) {
    if (!result[strategy]) {
      result[strategy] = value
    }
  }
  return result
}
