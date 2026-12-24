import {
  SHOW_SHORTCUTS_EVENT,
  SWITCH_THEME_EVENT
} from '../../controller/constants.js'
import { KBD } from '../../controller/keyboard.js'
import { SEARCH_KIND, type SearchItem } from './search-items.js'

const SHARED_TABS = [
  ['Source', 'The test code of the selected action'],
  ['Log', 'The selected action in detail'],
  ['Console', 'What the page, the test and the runner printed'],
  ['Network', 'Every request the page made'],
  ['Errors', 'What failed, and why'],
  ['Metadata', 'Browser, capabilities and options']
] as const
const PLAYER_TABS = [
  ['A11y', 'The page as a tree of roles and names'],
  ['Transcript', 'The run as text']
] as const

const event = (label: string, detail: string, name: string): SearchItem => ({
  kind: SEARCH_KIND.VIEW,
  label,
  detail,
  target: { type: 'event', name }
})

/** Where the search can take a reader besides the run's own entries. */
export function searchViews(playerMode: boolean): SearchItem[] {
  const tabs = playerMode ? [...SHARED_TABS, ...PLAYER_TABS] : SHARED_TABS
  return [
    ...tabs.map(([label, detail]): SearchItem => ({
      kind: SEARCH_KIND.VIEW,
      label,
      detail,
      target: { type: 'tab', label }
    })),
    ...(playerMode ? [event('Play or pause', 'Space', KBD.togglePlay)] : []),
    event('Switch theme', 'Light or dark', SWITCH_THEME_EVENT),
    event('Keyboard shortcuts', '?', SHOW_SHORTCUTS_EVENT)
  ]
}
