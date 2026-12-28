import type { LocatorSuggestion } from './failure-clue-types.js'
import { failedLocator } from './failure-values.js'
import { SNAPSHOT_PAGE_HEADER, parseSnapshotLine } from './snapshot-format.js'
import type { CommandLog } from './types.js'

const MAX_SUGGESTIONS = 3
/** Below this two names share too little to be called alike. */
const MIN_LIKENESS = 0.5

const ROLES_BY_COMMAND: readonly {
  command: RegExp
  roles: readonly string[]
}[] = [
  {
    command: /click|tap|submit/i,
    roles: [
      'button',
      'link',
      'menuitem',
      'tab',
      'checkbox',
      'radio',
      'switch',
      'option'
    ]
  },
  {
    command: /value|sendkeys|fill|type|clear/i,
    roles: ['textbox', 'searchbox', 'combobox', 'spinbutton', 'slider']
  }
]

interface Candidate extends LocatorSuggestion {
  line: number
  roleRank: number
  likeness: number
}

/** `[Page: Sign in — http://host/login]` → its address. */
export function snapshotPageUrl(snapshot?: string): string | undefined {
  const header = snapshot?.split('\n', 1)[0].trim()
  if (!header?.startsWith(SNAPSHOT_PAGE_HEADER) || !header.endsWith(']')) {
    return undefined
  }
  const url = header.slice(header.lastIndexOf(' ') + 1, -1)
  return URL.canParse(url) ? url : undefined
}

function pairsOf(text: string): Set<string> {
  const plain = text.toLowerCase().replace(/[^a-z0-9]/g, '')
  const pairs = new Set<string>()
  for (let at = 0; at < plain.length - 1; at++) {
    pairs.add(plain.slice(at, at + 2))
  }
  return pairs
}

/** How alike two texts are, 0 to 1, by the letter pairs they share. */
export function likeness(a: string, b: string): number {
  const left = pairsOf(a)
  const right = pairsOf(b)
  if (!left.size || !right.size) {
    return 0
  }
  const shared = [...left].filter((pair) => right.has(pair)).length
  return (2 * shared) / (left.size + right.size)
}

function rolesFor(command: string): readonly string[] {
  return (
    ROLES_BY_COMMAND.find((entry) => entry.command.test(command))?.roles ?? []
  )
}

function candidatesIn(
  lines: readonly string[],
  wanted: string,
  roles: readonly string[]
): Candidate[] {
  return lines.flatMap((text, line) => {
    const node = parseSnapshotLine(text)
    if (!node?.selector) {
      return []
    }
    const alike = Math.max(
      likeness(wanted, node.name),
      likeness(wanted, node.selector)
    )
    const roleRank = roles.indexOf(node.role)
    return roleRank === -1 && alike < MIN_LIKENESS
      ? []
      : [
          {
            label: node.name ? `${node.role} "${node.name}"` : node.role,
            selector: node.selector,
            line,
            roleRank: roleRank === -1 ? roles.length : roleRank,
            likeness: alike >= MIN_LIKENESS ? alike : 0
          }
        ]
  })
}

/** The line of the last element the test reached, which the one it could not find is usually beside. */
function lastUsedLine(
  lines: readonly string[],
  before: readonly CommandLog[]
): number {
  const used = before[before.length - 1]?.selector
  return used
    ? lines.findIndex((line) => line.trimEnd().endsWith(` ${used}`))
    : -1
}

function rankedCandidates(
  failed: CommandLog,
  before: readonly CommandLog[]
): Candidate[] {
  const wanted = failedLocator(failed)
  if (!failed.snapshotText || !wanted) {
    return []
  }
  const lines = failed.snapshotText.split('\n')
  const near = lastUsedLine(lines, before)
  const distance = (candidate: Candidate) =>
    near === -1 ? 0 : Math.abs(candidate.line - near)
  return candidatesIn(lines, wanted, rolesFor(failed.command))
    .filter((candidate) => candidate.selector !== wanted)
    .sort(
      (a, b) =>
        b.likeness - a.likeness ||
        a.roleRank - b.roleRank ||
        distance(a) - distance(b)
    )
}

/** Whether the page has an element whose name or locator is like the one that matched none. */
export function hasLikeElement(failed: CommandLog): boolean {
  return (rankedCandidates(failed, [])[0]?.likeness ?? 0) > 0
}

/** Elements on the page the failed command could have meant: alike by name or locator first, then of the kind the command acts on, nearest the last element it used. Out of many with none alike, only the likeliest kind is offered, and nothing when that is many too. */
export function locatorSuggestions(
  failed: CommandLog,
  before: readonly CommandLog[]
): LocatorSuggestion[] {
  let offered = rankedCandidates(failed, before)
  if (!offered[0]?.likeness && offered.length > MAX_SUGGESTIONS) {
    const [{ roleRank }] = offered
    offered = offered.filter((candidate) => candidate.roleRank === roleRank)
    if (offered.length > MAX_SUGGESTIONS) {
      return []
    }
  }
  return offered
    .slice(0, MAX_SUGGESTIONS)
    .map(({ label, selector }) => ({ label, selector }))
}
