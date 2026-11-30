// The values a finished trace shows were typed into a password field, so redaction can mask them wherever they appear.

import {
  asVNode,
  childrenOf,
  isPasswordFieldType,
  isRedactableValue,
  MASKED_VALUE,
  typedText,
  typingTargetOf,
  type CommandLog,
  type TraceLog
} from '@wdio/devtools-shared'
import { MAX_TYPED_PASSWORDS } from './constants.js'

/** What one row typed: the text, and the parts it was sent in when there were several. */
export interface TypedPassword {
  text: string
  parts?: string[]
}

/** Nightwatch's locate strategies, which a typing row can carry before its selector. */
const LOCATE_STRATEGIES: ReadonlySet<string> = new Set([
  'css selector',
  'xpath',
  'link text',
  'partial link text',
  'tag name'
])

/** A selector that names a password field when the page itself does not show it. */
const PASSWORD_SELECTOR = /pass|pwd|secret/i

const SELECTOR_WORD = /[\w-]+/g

/** Key names a `keys` command presses rather than types, as WebdriverIO and Nightwatch take them. */
const KEY_NAME =
  /^(?:enter|return|tab|back ?space|escape|esc|space|delete|insert|home|end|page ?(?:up|down)|arrow ?(?:up|down|left|right)|(?:up|down|left|right) ?arrow|shift|control|ctrl|alt|meta|command|cancel|clear|help|pause|f\d{1,2}|numpad ?\d)$/i

const REF_ATTR = 'data-wdio-ref'
const FIELD_ATTRIBUTES: ReadonlySet<string> = new Set(['type', 'id', 'name'])

/** An input's attributes as the recording last set them. */
type Field = Partial<Record<'type' | 'id' | 'name', unknown>>

/** Adds a field's id and name when it is a password field. */
function noteIfPassword(field: Field, names: Set<string>): void {
  if (!isPasswordFieldType(field.type)) {
    return
  }
  for (const value of [field.id, field.name]) {
    if (typeof value === 'string' && value) {
      names.add(value)
    }
  }
}

/** Each input among the nodes, by its ref; a scan with its own stack, since a page's size and nesting are untrusted. */
function inputsIn(nodes: readonly unknown[]): [string | undefined, Field][] {
  const inputs: [string | undefined, Field][] = []
  const stack = [...nodes]
  while (stack.length) {
    const node = asVNode(stack.pop())
    if (!node?.props) {
      continue
    }
    if (node.type === 'input') {
      const { type, id, name } = node.props
      const ref = node.props[REF_ATTR]
      inputs.push([
        typeof ref === 'string' ? ref : undefined,
        { type, id, name }
      ])
    }
    for (const child of childrenOf(node)) {
      stack.push(child)
    }
  }
  return inputs
}

/** The ids and names of every input the recorded DOM held as a password field at any point, followed through the changes to its type, id and name in the order they were recorded. */
function passwordFieldNames(mutations: TraceLog['mutations']): Set<string> {
  const names = new Set<string>()
  const fields = new Map<string, Field>()
  for (const mutation of mutations) {
    for (const [ref, field] of inputsIn(mutation.addedNodes)) {
      if (ref !== undefined) {
        fields.set(ref, field)
      }
      noteIfPassword(field, names)
    }
    const { attributeName, target } = mutation
    const field =
      mutation.type === 'attributes' && target !== undefined
        ? fields.get(target)
        : undefined
    if (field && attributeName && FIELD_ATTRIBUTES.has(attributeName)) {
      field[attributeName as keyof Field] = mutation.attributeValue
      noteIfPassword(field, names)
    }
  }
  return names
}

/** A row's selector, or the selector of the row that issued it. */
function selectorOf(
  command: CommandLog,
  byId: ReadonlyMap<number, CommandLog>
): string | undefined {
  if (command.selector) {
    return command.selector
  }
  const parent =
    command.parentId === undefined ? undefined : byId.get(command.parentId)
  return parent?.selector || undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A Python row records the text and its characters in one object. */
function partText(part: unknown): unknown {
  if (!isRecord(part)) {
    return part
  }
  return typeof part.text === 'string' ? part.text : typedText(part.value)
}

/** What a typing row typed: its arguments after the field it names. */
function typedBy(
  command: CommandLog,
  selector: string | undefined,
  atFocus: boolean
): TypedPassword {
  let args = [...command.args]
  while (
    args.length > 1 &&
    (args[0] === selector ||
      (typeof args[0] === 'string' && LOCATE_STRATEGIES.has(args[0])))
  ) {
    args = args.slice(1)
  }
  const parts = args
    .flatMap((arg) => (Array.isArray(arg) ? arg : [arg]))
    .map(partText)
    .filter(
      (part) => !(atFocus && typeof part === 'string' && KEY_NAME.test(part))
    )
  const strings = parts.filter(
    (part): part is string => typeof part === 'string' && part !== ''
  )
  return {
    text: typedText(parts),
    ...(strings.length > 1 ? { parts: strings } : {})
  }
}

const PLAIN_NAME = /^[\w-]+$/

/** Whether a selector refers to a field by this id or name: as one of its words, or, for a name holding other characters, whole as a CSS-escaped `#id`, a quoted value or an unquoted `=value`. */
function refersTo(selector: string, words: readonly string[], name: string) {
  if (PLAIN_NAME.test(name)) {
    return words.includes(name)
  }
  const escaped = name.replace(/[^\w-]/g, '\\$&')
  return (
    selector.includes(`#${escaped}`) ||
    selector.includes(`"${name}"`) ||
    selector.includes(`'${name}'`) ||
    selector.includes(`=${name}]`) ||
    selector.endsWith(`=${name}`)
  )
}

/** Whether a selector names a password field, by the recorded DOM or by its own words. */
function namesPasswordField(
  selector: string,
  fieldNames: ReadonlySet<string>
): boolean {
  if (PASSWORD_SELECTOR.test(selector)) {
    return true
  }
  const words = selector.match(SELECTOR_WORD) ?? []
  return [...fieldNames].some((name) => refersTo(selector, words, name))
}

/** Every value long enough to redact that the trace shows was typed into a password field, once per way it was sent, in the order typed; refuses a trace with more than MAX_TYPED_PASSWORDS, since redacting only some of them would return the rest. Typing into an element counts when its selector names a password field, or when it has no selector, as a field an adapter could not check counts; typing at the focus counts when the last field the run named was a password field. */
export function typedPasswords(
  trace: Pick<TraceLog, 'commands' | 'mutations'>
): TypedPassword[] {
  const fieldNames = passwordFieldNames(trace.mutations)
  const byId = new Map(
    trace.commands.flatMap((command) =>
      command.id === undefined ? [] : [[command.id, command] as const]
    )
  )
  const found = new Map<string, TypedPassword>()
  let lastField: string | undefined
  for (const command of trace.commands) {
    const target = typingTargetOf(command.command)
    const selector = selectorOf(command, byId)
    if (target === 'element') {
      lastField = selector
    }
    const field = target === 'focus' ? lastField : selector
    const typed = target
      ? typedBy(command, field, target === 'focus')
      : undefined
    const intoPassword =
      target === 'focus'
        ? field !== undefined && namesPasswordField(field, fieldNames)
        : field === undefined || namesPasswordField(field, fieldNames)
    // A password typed whole and again in parts is kept once per way it was sent, since each leaves its own forms in the trace.
    const key = typed && JSON.stringify([typed.text, typed.parts])
    if (
      typed &&
      key &&
      intoPassword &&
      typed.text !== MASKED_VALUE &&
      isRedactableValue(typed.text) &&
      !found.has(key)
    ) {
      if (found.size === MAX_TYPED_PASSWORDS) {
        throw new Error(
          `The trace typed passwords in more than ${MAX_TYPED_PASSWORDS} different ways, too many to redact; open it with redact: false to read it unredacted`
        )
      }
      found.set(key, typed)
    }
    if (!target && selector) {
      lastField = selector
    }
  }
  return [...found.values()]
}
