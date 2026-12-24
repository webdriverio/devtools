import { describe, it, expect } from 'vitest'
import type {
  CommandLog,
  TraceActionChild,
  TraceActionGroupNode
} from '@wdio/devtools-shared'

import {
  activeAncestorKeys,
  childrenOf,
  defaultCommandExpanded,
  nodeKey,
  rowKey
} from '../src/components/workbench/action-tree.js'

function group(
  callId: string,
  children: TraceActionChild[],
  failed = false
): TraceActionGroupNode {
  return {
    callId,
    title: callId,
    startTime: 0,
    endTime: 10,
    children,
    ...(failed ? { failed } : {})
  }
}

const NESTED = group('hook', [
  { group: group('fixture', [{ commandIndex: 0 }, { commandIndex: 1 }]) },
  { commandIndex: 2 }
])

const ancestors = (activeCommandIndex?: number) =>
  activeAncestorKeys([{ group: NESTED }], activeCommandIndex)

describe('activeAncestorKeys', () => {
  it('lists every node above the active command, across nested groups', () => {
    expect([...ancestors(1)]).toEqual(['group:hook', 'group:fixture'])
    expect([...ancestors(2)]).toEqual(['group:hook'])
  })

  it('is empty when no command is active or the active one is not in the tree', () => {
    expect(ancestors().size).toBe(0)
    expect(ancestors(7).size).toBe(0)
  })
})

describe('rowKey', () => {
  it('keys a group row on its callId', () => {
    expect(
      rowKey({ kind: 'group', group: NESTED, depth: 0, expanded: true })
    ).toBe('group:hook')
  })

  it('keys a command row on its command index', () => {
    expect(rowKey({ kind: 'command', commandIndex: 2, depth: 1 })).toBe(
      'command:2'
    )
  })

  it('separates a numeric callId from the command index it reads as', () => {
    const numeric = rowKey({
      kind: 'group',
      group: group('2', []),
      depth: 0,
      expanded: false
    })

    expect(numeric).not.toBe(
      rowKey({ kind: 'command', commandIndex: 2, depth: 0 })
    )
  })
})

// A wait (command 0) that issued two reads (1, 2), inside a group.
const WAIT = {
  commandIndex: 0,
  children: [{ commandIndex: 1 }, { commandIndex: 2 }]
}
const WITH_WAIT = group('test', [WAIT, { commandIndex: 3 }])
const commands = (failedIndex?: number): CommandLog[] =>
  [0, 1, 2, 3].map((i) => ({
    command: 'c',
    args: [],
    timestamp: i,
    ...(i === failedIndex ? { error: new Error('timed out') } : {})
  }))

describe('a command that issued others', () => {
  const holding = (activeCommandIndex?: number) =>
    activeAncestorKeys([{ group: WITH_WAIT }], activeCommandIndex)

  it('counts its rows among the commands its group holds', () => {
    expect([...holding(2)]).toEqual(['group:test', 'command:0'])
  })

  it('opens by default when it failed or holds the active command, and stays shut otherwise', () => {
    expect(defaultCommandExpanded(WAIT, commands(0), holding())).toBe(true)
    expect(defaultCommandExpanded(WAIT, commands(), holding(2))).toBe(true)
    expect(defaultCommandExpanded(WAIT, commands(), holding(0))).toBe(false)
    expect(defaultCommandExpanded(WAIT, commands(3), holding(3))).toBe(false)
  })

  it('stays shut when its failure was a poll a passing wait retried past', () => {
    const rows = commands(0)
    expect(
      defaultCommandExpanded(WAIT, rows, holding(), new Set([rows[0]]))
    ).toBe(false)
  })

  it('keys a command node the way its row is keyed', () => {
    expect(nodeKey(WAIT)).toBe(
      rowKey({ kind: 'command', commandIndex: 0, depth: 0 })
    )
    expect(nodeKey({ group: NESTED })).toBe('group:hook')
  })
})

describe('childrenOf', () => {
  it("reads a group's children and the rows a command issued", () => {
    expect(childrenOf({ group: NESTED })).toHaveLength(2)
    expect(childrenOf(WAIT)).toEqual(WAIT.children)
    expect(childrenOf({ commandIndex: 3 })).toEqual([])
  })
})
