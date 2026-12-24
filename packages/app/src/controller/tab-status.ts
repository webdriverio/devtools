import type { GroupOutcome, StateTally } from '../utils/test-outcome.js'

const COLOR: Partial<Record<GroupOutcome, string>> = {
  running: '#3794ff',
  failed: '#f14c4c',
  passed: '#2ea043'
}

/** The run's result in a tab title's few visible characters. */
export function tabTitle(
  appTitle: string,
  status: GroupOutcome,
  { total, passed, failed, skipped }: StateTally
): string {
  const result = {
    running: `${passed + failed + skipped}/${total} running`,
    failed: `✗ ${failed} failed`,
    passed: `✓ ${passed} passed`,
    skipped: '',
    idle: ''
  }[status]
  return result ? `${result} · ${appTitle}` : appTitle
}

/** `assets/icons/logo.svg`, with room for the badge: an icon given as a data URL can load no other image. */
const logo = (badge: string): string =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect fill="#EA5906" width="64" height="64" rx="5"/><path fill="#fff" d="M8,16 L8,48 L6,48 L6,16 L8,16 Z M43,16 C51.836556,16 59,23.163444 59,32 C59,40.836556 51.836556,48 43,48 C34.163444,48 27,40.836556 27,32 C27,23.163444 34.163444,16 43,16 Z M27,16 L14.106,47.9992078 L11.999,47.9992078 L24.894,16 L27,16 Z M43,18 C35.2680135,18 29,24.2680135 29,32 C29,39.7319865 35.2680135,46 43,46 C50.7319865,46 57,39.7319865 57,32 C57,24.2680135 50.7319865,18 43,18 Z"/><circle cx="50" cy="50" r="12" fill="${badge}" stroke="#fff" stroke-width="4"/></svg>`
  )}`

let original: { title: string; icon: string } | undefined

/** Shows the run's result in the browser tab, so it can be read while another window is in front. */
export function showTabStatus(status: GroupOutcome, tally: StateTally): void {
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
  original ??= { title: document.title, icon: link?.href ?? '' }
  document.title = tabTitle(original.title, status, tally)
  const color = COLOR[status]
  const icon = color ? logo(color) : original.icon
  if (link && link.href !== icon) {
    link.href = icon
  }
}
