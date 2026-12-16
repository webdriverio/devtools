// How a tree row's actions render: under the row, or apart when no row holds them.

import { html, nothing } from 'lit'

import '../workbench/actions.js'
import type { CommandLog } from '@wdio/devtools-shared'
import {
  cachedActionsByEntry,
  hasActions,
  splitUnassigned,
  type ActionScope,
  type ActionsByEntry
} from './entry-actions.js'
import { entryMeta } from './entry-meta.js'
import type { TestEntry } from './types.js'

/** A row's own actions, listed under it ahead of its child rows. */
export const renderEntryActions = (scope: ActionScope) =>
  html`<wdio-devtools-actions
    slot="children"
    .scope=${scope}
  ></wdio-devtools-actions>`

/** Actions of no row in the tree, listed apart so none of the run's actions goes missing. */
export const renderOutsideActions = (scope: ActionScope) =>
  html`<section aria-label="Actions outside a test" class="pb-1">
    <h4
      class="px-3 pt-2 pb-1 uppercase font-bold text-[10px] tracking-[0.8px] text-disabledForeground"
    >
      Actions outside a test
    </h4>
    <wdio-devtools-actions .scope=${scope}></wdio-devtools-actions>
  </section>`

/** The actions of no row: those that ran before every test above the tree, the rest below it. */
export function outsideActions(actions: ActionsByEntry) {
  const [above, below] = splitUnassigned(actions)
  return {
    above: hasActions(above) ? renderOutsideActions(above) : nothing,
    below: hasActions(below) ? renderOutsideActions(below) : nothing
  }
}

/** What the tree lists of the run's actions, worked out once a render: each row's lists and summary, and what no row holds. */
export class TreeActions {
  #group = cachedActionsByEntry()
  #actions?: ActionsByEntry

  /** Owners come from the whole tree, so a filtered-out test's actions are hidden with it, not shown as untagged. */
  update(
    commands: readonly CommandLog[] | undefined,
    mutations: readonly TraceMutation[] | undefined,
    suites: unknown,
    entries: () => readonly TestEntry[]
  ) {
    this.#actions = this.#group(commands, mutations, suites, entries)
  }

  /** A row's actions before and after its children, and its summary. */
  row(entry: TestEntry) {
    const before = this.#actions?.byUid.get(entry.uid)
    const after = this.#actions?.afterChildren.get(entry.uid)
    return {
      before: hasActions(before) ? renderEntryActions(before) : nothing,
      after: hasActions(after) ? renderEntryActions(after) : nothing,
      listsActions: hasActions(before) || hasActions(after),
      meta: entryMeta(entry, before, after)
    }
  }

  outside() {
    return this.#actions
      ? outsideActions(this.#actions)
      : { above: nothing, below: nothing }
  }
}
