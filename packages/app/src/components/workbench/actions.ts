import { Element } from '@core/element'
import { html, css, nothing } from 'lit'
import { customElement, property, state } from 'lit/decorators.js'
import { repeat } from 'lit/directives/repeat.js'
import { consume } from '@lit/context'

import {
  retriedRows,
  type CommandLog,
  type TraceActionChild
} from '@wdio/devtools-shared'
import {
  mutationContext,
  commandContext,
  actionGroupsContext
} from '../../controller/context.js'

import '../placeholder.js'
import './actionItems/command.js'
import './actionItems/group.js'
import './actionItems/mutation.js'
import { ACTION_ROW_HEIGHT, type RowRevealKey } from './actionItems/item.js'
import { PinnedRows, scrollParent } from '../pinned-rows-controller.js'
import {
  focusGroup,
  groupPins,
  renderPinnedGroups,
  PINNED_GROUP_STYLES,
  type GroupPin
} from './pinned-groups.js'
import { elapsedSince } from '../../utils/elapsed.js'
import { entryDuration, stepDurations } from './actionItems/duration.js'
import { activeSpanAt } from './active-entry.js'
import {
  activeAncestorKeys,
  childrenOf,
  defaultCommandExpanded,
  nodeKey,
  rowKey,
  type ActionTreeRow,
  type RowToggleDetail
} from './action-tree.js'
import {
  activeAncestorIds,
  defaultLiveExpanded,
  liveActionRows,
  liveRowKey,
  visibleMutations,
  type LiveRow,
  type TimelineEntry
} from './live-action-rows.js'
import type { ActionScope } from '../sidebar/entry-actions.js'
import {
  ACTION_SHOWN_EVENT,
  PINNED_ROWS,
  ROW_REVEALED_EVENT
} from '../../controller/constants.js'

const SOURCE_COMPONENT = 'wdio-devtools-actions'

/** Horizontal shift per tree depth level in the player's action tree. */
const TREE_INDENT_PX = 14

let lastRunActive:
  | {
      timeline: readonly TimelineEntry[]
      time: number
      active?: TimelineEntry
    }
  | undefined

/** The run's current action at a playback time, worked out once however many scoped lists ask for the same tick. */
function runActiveAt(
  timeline: readonly TimelineEntry[],
  time: number
): TimelineEntry | undefined {
  if (lastRunActive?.timeline !== timeline || lastRunActive.time !== time) {
    lastRunActive = { timeline, time, active: activeSpanAt(timeline, time) }
  }
  return lastRunActive.active
}

/** The action last selected anywhere: a list whose scope changes takes it once it holds it. */
let lastSelected: TimelineEntry | undefined

/** What every row of one tree render shares. */
interface TreeView {
  commands: CommandLog[]
  gaps: Array<number | undefined>
  retried: ReadonlySet<CommandLog>
  isExpanded: (node: TraceActionChild) => boolean
}

@customElement(SOURCE_COMPONENT)
export class DevtoolsActions extends Element {
  static styles = [
    ...Element.styles,
    PINNED_GROUP_STYLES,
    css`
      :host {
        display: flex;
        flex-direction: column;
        width: 100%;
        /* The panel's width is fixed by its drag handle; single-line rows must
           clip inside it rather than widen it (or scroll it) to fit. */
        min-width: 0;
        /* clip, not hidden: hidden makes the host a scroll container, and the
           tree's pinned rows would pin inside it rather than to the list that
           scrolls. */
        overflow-x: clip;
      }

      /* Wraps the rows so the rail spans the full content height — the host
         itself is stretched to the viewport by the row-flex tab. */
      .timeline {
        position: relative;
        display: flex;
        flex-direction: column;
        padding: 8px 8px 12px;
      }

      /* Vertical rail threading the action icon chips. */
      .timeline::before {
        content: '';
        position: absolute;
        left: 28px;
        top: 18px;
        bottom: 18px;
        width: 1px;
        background: var(--vscode-panel-border);
        pointer-events: none;
      }

      /* Tree mode indents rows, so the straight rail no longer lines up. */
      .timeline.tree::before {
        display: none;
      }

      /* Scrolled or focused into view below whatever is pinned over it. */
      .timeline
        :is(
          wdio-devtools-command-item,
          wdio-devtools-mutation-item,
          wdio-devtools-group-item
        ) {
        scroll-margin-top: var(--rows-above, 0px);
      }

      /* Listed under a tree row, which already supplies the indent. */
      :host([scoped]) .timeline {
        padding: 0 0 2px;
      }
      :host([scoped]) .timeline::before {
        left: 20px;
        top: 10px;
        bottom: 10px;
      }
    `
  ]

  @consume({ context: mutationContext, subscribe: true })
  mutations: TraceMutation[] = []

  @consume({ context: commandContext, subscribe: true })
  commands: CommandLog[] = []

  @consume({ context: actionGroupsContext, subscribe: true })
  groups?: TraceActionChild[]

  /** One tree row's actions, listed under that row instead of the whole run's. */
  @property({ attribute: false })
  scope?: ActionScope

  @property({ type: Boolean, reflect: true })
  scoped = false

  /** Px at the top of the scrolled list already taken by a row pinned above this one (a trace's, in a list of traces). */
  @property({ type: Number })
  pinOffset = 0

  /** Most step rows the tree pins; past it the outer ones fold into the first. */
  @property({ type: Number })
  pinnedRows = PINNED_ROWS

  // Only a tree has rows to pin, so a list of one test's actions never listens to the scroll.
  #pins = new PinnedRows<GroupPin>(this, {
    scroller: () =>
      this.groups?.length && !this.scope ? scrollParent(this) : undefined,
    candidates: () => groupPins(this.renderRoot),
    key: (pin) => pin.key,
    rowHeight: ACTION_ROW_HEIGHT,
    maxRows: () => this.pinnedRows,
    offset: () => this.pinOffset,
    focus: (pin) => focusGroup(this.renderRoot, pin)
  })

  protected willUpdate(changed: Map<string, unknown>): void {
    if (changed.has('scope')) {
      this.scoped = this.scope !== undefined
      // An action can move to another list as the tree learns its step's times, and its highlight moves with it.
      const claim = this.activeEntry ?? lastSelected
      const active = this.#owns(claim) ? claim : undefined
      if (active !== this.activeEntry) {
        this.activeEntry = active
      }
    }
    const pinned = this.groups?.length && !this.scope ? this.pinnedRows : 0
    this.style.setProperty(
      '--rows-above',
      `${this.pinOffset + pinned * ACTION_ROW_HEIGHT}px`
    )
  }

  get #commands(): CommandLog[] {
    return this.scope?.commands ?? this.commands ?? []
  }

  get #mutations(): TraceMutation[] {
    return this.scope?.mutations ?? this.mutations ?? []
  }

  // The selected timeline row, tracked by object reference — timestamps aren't
  // unique (commands logged in the same millisecond would all match), so
  // reference identity is what highlights exactly one row.
  @state()
  private activeEntry?: TimelineEntry

  // User chevron toggles, by row key; an untouched group or a row that issued
  // others follows the default (failed or containing the active command → open).
  @state()
  private expandOverrides: ReadonlyMap<string, boolean> = new Map()

  // The one row showing its label in full. Held here, not per row, so clicking
  // a row folds whichever was open — otherwise every row the user ever clicked
  // stays wrapped and the panel goes ragged again.
  @state()
  private revealedRow?: RowRevealKey

  #onRowReveal = (event: Event) => {
    const key = (event as CustomEvent<RowRevealKey | undefined>).detail
    this.revealedRow = key === this.revealedRow ? undefined : key
    // One row in full across every test's list, not one per list.
    if (this.revealedRow !== undefined) {
      window.dispatchEvent(
        new CustomEvent(ROW_REVEALED_EVENT, { detail: this })
      )
    }
  }

  #onOtherRowRevealed = (event: Event) => {
    if ((event as CustomEvent<DevtoolsActions>).detail !== this) {
      this.revealedRow = undefined
    }
  }

  #onGroupToggle = (event: Event) => {
    const { key, expanded } = (event as CustomEvent<RowToggleDetail>).detail
    const next = new Map(this.expandOverrides)
    next.set(key, !expanded)
    this.expandOverrides = next
  }

  /** Each test's list hears every selection, so it takes only its own: one highlight, one Source jump. */
  #owns(entry: TimelineEntry | undefined): entry is TimelineEntry {
    if (!entry) {
      return false
    }
    return (
      !this.scope ||
      ('command' in entry
        ? this.scope.commands.includes(entry)
        : this.scope.mutations.includes(entry))
    )
  }

  // Follow the call site in the Source editor passively: the Log tab is what
  // surfaces on a command click, so stealing focus to Source would flash.
  #trackSource(entry: TimelineEntry | undefined) {
    if (entry && 'command' in entry && entry.callSource) {
      window.dispatchEvent(
        new CustomEvent('app-source-track', {
          detail: { callSource: entry.callSource }
        })
      )
    }
  }

  #onShowCommand = (event: Event) => {
    const command = (event as CustomEvent<{ command?: CommandLog }>).detail
      ?.command
    lastSelected = command
    this.activeEntry = this.#owns(command) ? command : undefined
    this.#trackSource(this.activeEntry)
  }

  #onSelectMutation = (event: Event) => {
    const mutation = (event as CustomEvent<TraceMutation>).detail
    lastSelected = mutation
    this.activeEntry = this.#owns(mutation) ? mutation : undefined
  }

  // Screencast playback drives the highlight to the action at the current frame.
  // Only acts when the active action changes, so the editor isn't re-scrolled on
  // every timeupdate tick.
  #onScreencastProgress = (event: Event) => {
    const { time } = (event as CustomEvent<{ time: number }>).detail
    // The run's current action, not the scope's latest, or every earlier test would light its last row.
    const current = this.scope
      ? runActiveAt(this.scope.timeline, time)
      : activeSpanAt(this.#sortedEntries(), time)
    // Playback moves the selection too, so a list rebuilt later claims what plays now.
    lastSelected = current
    const active = this.#owns(current) ? current : undefined
    if (active === this.activeEntry) {
      return
    }
    this.activeEntry = active
    this.#trackSource(active)
  }

  connectedCallback(): void {
    super.connectedCallback()
    window.addEventListener('show-command', this.#onShowCommand)
    window.addEventListener('app-mutation-select', this.#onSelectMutation)
    window.addEventListener(ROW_REVEALED_EVENT, this.#onOtherRowRevealed)
    window.addEventListener(
      'app-screencast-progress',
      this.#onScreencastProgress
    )
  }

  disconnectedCallback(): void {
    super.disconnectedCallback()
    window.removeEventListener('show-command', this.#onShowCommand)
    window.removeEventListener('app-mutation-select', this.#onSelectMutation)
    window.removeEventListener(ROW_REVEALED_EVENT, this.#onOtherRowRevealed)
    window.removeEventListener(
      'app-screencast-progress',
      this.#onScreencastProgress
    )
  }

  // Document loads + commands merged and ordered by time, nested rows included.
  #sortedEntries(): TimelineEntry[] {
    return [...visibleMutations(this.#mutations), ...this.#commands].sort(
      (a, b) => a.timestamp - b.timestamp
    )
  }

  // Keep the action that's playing in view as the screencast scrubs.
  updated(changed: Map<string, unknown>): void {
    if (!changed.has('activeEntry') || this.activeEntry === undefined) {
      return
    }
    const reveal = () =>
      this.renderRoot
        .querySelector('[active]')
        ?.scrollIntoView({ block: 'nearest' })
    if (!this.scope) {
      return reveal()
    }
    // A tree row folded over this list opens first, and renders on its own update.
    this.dispatchEvent(new Event(ACTION_SHOWN_EVENT, { bubbles: true }))
    requestAnimationFrame(reveal)
  }

  // Player tree mode: group rows expand/collapse; leaf rows are the same
  // command items as the flat list, indented under their group.
  #renderTree(rootChildren: TraceActionChild[]) {
    const commands = this.commands || []
    const activeIndex =
      this.activeEntry && 'command' in this.activeEntry
        ? commands.indexOf(this.activeEntry)
        : -1
    const ancestors = activeAncestorKeys(
      rootChildren,
      activeIndex >= 0 ? activeIndex : undefined
    )
    const retried = retriedRows(commands)
    const view: TreeView = {
      commands,
      gaps: stepDurations(commands.map((command) => command.timestamp)),
      retried,
      isExpanded: (node: TraceActionChild) =>
        this.expandOverrides.get(nodeKey(node)) ??
        ('group' in node
          ? true
          : defaultCommandExpanded(node, commands, ancestors, retried))
    }
    return html`<div
      class="timeline tree"
      @group-toggle=${this.#onGroupToggle}
      @row-reveal=${this.#onRowReveal}
    >
      ${renderPinnedGroups(this.#pins, this.pinnedRows, this.pinOffset)}
      ${this.#renderTreeLevel(rootChildren, 0, view)}
    </div>`
  }

  // Nested, so each group's block spans its rows: what the pinned rows measure.
  #renderTreeLevel(
    children: TraceActionChild[],
    depth: number,
    view: TreeView
  ): unknown {
    return repeat(children, nodeKey, (child) => {
      const nested = childrenOf(child)
      const expanded =
        ('group' in child || nested.length > 0) && view.isExpanded(child)
      const below = expanded
        ? this.#renderTreeLevel(nested, depth + 1, view)
        : nothing
      if ('group' in child) {
        const row: ActionTreeRow = {
          kind: 'group',
          group: child.group,
          depth,
          expanded
        }
        return html`<div
          class="group-block"
          data-key=${nodeKey(child)}
          data-title=${child.group.title}
          data-depth=${depth}
          data-failed=${Boolean(child.group.failed)}
        >
          ${this.#renderTreeRow(row, view)}${below}
        </div>`
      }
      const row: ActionTreeRow = {
        kind: 'command',
        commandIndex: child.commandIndex,
        depth,
        ...(nested.length ? { expanded } : {})
      }
      return html`${this.#renderTreeRow(row, view)}${below}`
    })
  }

  #renderTreeRow(row: ActionTreeRow, view: TreeView) {
    const { commands, gaps, retried } = view
    const indent = `padding-left: ${row.depth * TREE_INDENT_PX}px`
    const key = rowKey(row)
    if (row.kind === 'group') {
      return html`
        <wdio-devtools-group-item
          style="${indent}"
          .group=${row.group}
          ?expanded=${row.expanded}
          .revealKey=${key}
          ?revealed=${key === this.revealedRow}
        ></wdio-devtools-group-item>
      `
    }
    const entry = commands[row.commandIndex]
    if (!entry) {
      return nothing
    }
    // Reconstructed zips carry the real invocation span; gap is the fallback.
    const duration = entryDuration(entry, gaps[row.commandIndex])
    return html`
      <wdio-devtools-command-item
        style=${indent}
        elapsedTime=${elapsedSince(commands, entry)}
        .duration=${duration}
        .entry=${entry}
        ?retried=${retried.has(entry)}
        ?active=${entry === this.activeEntry}
        .revealKey=${key}
        ?revealed=${key === this.revealedRow}
        .toggleKey=${row.expanded === undefined ? undefined : key}
        ?expanded=${Boolean(row.expanded)}
      ></wdio-devtools-command-item>
    `
  }

  render() {
    if (this.groups?.length && !this.scope) {
      return this.#renderTree(this.groups)
    }
    const entries = this.#sortedEntries()

    if (!entries.length) {
      return this.scope
        ? nothing
        : html`<wdio-devtools-placeholder></wdio-devtools-placeholder>`
    }
    const commands = this.#commands
    const ancestors = activeAncestorIds(commands, this.activeEntry)
    const retried = retriedRows(commands)
    const rows = liveActionRows(
      this.#mutations,
      commands,
      (node) =>
        this.expandOverrides.get(liveRowKey(node.command)) ??
        defaultLiveExpanded(node, ancestors, retried)
    )
    // Gaps between every entry in time order: tree order, or a collapsed row, would change a row's fallback duration.
    // A scope is a slice of the run, so its gaps were measured across the whole run.
    const gapOf = this.scope?.gapOf ?? this.#gapsOf(entries)
    // A nested row is indented, so the straight rail no longer lines up.
    const nested = rows.some((row) => row.key !== undefined)

    // Keyed by reference, the same identity `activeEntry` uses: timestamps
    // aren't unique, and an index would hand a row's local state to whatever
    // entry sorts into that position next.
    return html`<div
      class="timeline ${nested ? 'tree' : ''}"
      @group-toggle=${this.#onGroupToggle}
      @row-reveal=${this.#onRowReveal}
    >
      ${repeat(
        rows,
        (row) => row.entry,
        (row) =>
          this.#renderLiveRow(row, entries, gapOf.get(row.entry), retried)
      )}
    </div>`
  }

  #gapsOf(entries: TimelineEntry[]) {
    const gaps = stepDurations(entries.map((entry) => entry.timestamp))
    return new Map(entries.map((entry, i) => [entry, gaps[i]]))
  }

  #renderLiveRow(
    { entry, depth, expanded, key }: LiveRow,
    entries: TimelineEntry[],
    gap: number | undefined,
    retried: ReadonlySet<CommandLog>
  ) {
    // Timed against the merged list, so the top row always reads zero: a
    // document load can precede the first command. A scope is timed from the
    // whole run's merged list, as the flat list was.
    const start = this.scope ? this.scope.start : undefined
    const elapsedTime =
      start === undefined
        ? elapsedSince(entries, entry)
        : entry.timestamp - start
    const duration = entryDuration(entry, gap)
    const active = entry === this.activeEntry
    const revealed = entry === this.revealedRow
    const indent = depth ? `padding-left: ${depth * TREE_INDENT_PX}px` : ''

    if ('command' in entry) {
      return html`
        <wdio-devtools-command-item
          style=${indent}
          elapsedTime=${elapsedTime}
          .duration=${duration}
          .entry=${entry}
          ?retried=${retried.has(entry)}
          ?active=${active}
          .revealKey=${entry}
          ?revealed=${revealed}
          .toggleKey=${key}
          ?expanded=${Boolean(expanded)}
        ></wdio-devtools-command-item>
      `
    }

    return html`
      <wdio-devtools-mutation-item
        elapsedTime=${elapsedTime}
        .duration=${duration}
        .entry=${entry}
        ?active=${active}
        .revealKey=${entry}
        ?revealed=${revealed}
      ></wdio-devtools-mutation-item>
    `
  }
}

declare global {
  interface HTMLElementTagNameMap {
    [SOURCE_COMPONENT]: DevtoolsActions
  }
}
