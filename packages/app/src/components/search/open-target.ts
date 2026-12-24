import type { CommandLog } from '@wdio/devtools-shared'

import {
  OPEN_DOCK_TAB_EVENT,
  REVEAL_LOG_EVENT,
  SELECT_REQUEST_EVENT,
  TRACE_RUN_SELECT_EVENT
} from '../../controller/constants.js'
import { emit } from '../../controller/keyboard.js'
import type { SearchTarget } from './search-items.js'

/** Makes `command` the shown action, as a click on its row does; the player's clock follows it. */
export const showCommand = (command: CommandLog): void =>
  emit('show-command', { command })

/** Shows what a search result names, through the same events its own panel uses; `from` is where the app listens for those that name a test or a trace. */
export function openTarget(target: SearchTarget, from: HTMLElement): void {
  const announce = (name: string, detail: unknown) =>
    from.dispatchEvent(
      new CustomEvent(name, { detail, bubbles: true, composed: true })
    )
  switch (target.type) {
    case 'command':
      return void showCommand(target.command)
    case 'test':
      return void announce('app-test-select', target.uid)
    case 'trace':
      return void announce(TRACE_RUN_SELECT_EVENT, target.id)
    case 'request':
      emit(OPEN_DOCK_TAB_EVENT, { label: 'Network' })
      return emit(SELECT_REQUEST_EVENT, target.id)
    case 'log':
      emit(OPEN_DOCK_TAB_EVENT, { label: 'Console' })
      return emit(REVEAL_LOG_EVENT, target.at)
    case 'tab':
      return emit(OPEN_DOCK_TAB_EVENT, { label: target.label })
    case 'event':
      return emit(target.name)
  }
}
