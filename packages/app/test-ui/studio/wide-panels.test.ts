// Wide panels, widened by their button or by Compare, are sized by a divider as the others are.

import { COMPARE_TAB, OPEN_DOCK_TAB_EVENT } from '@/controller/constants.js'
import { emit } from '@/controller/keyboard.js'
import type { DevtoolsStudio } from '@components/studio/studio.js'

import { COMMANDS, failing, FINISHED } from './run.js'
import { settle } from '../support/mount.js'
import { shadow } from '../support/queries.js'
import { baselineMap, preservedAttempt } from './panels-fixtures.js'
import { mountStudio } from './fixtures.js'

const SIZES = [
  'studioWidePanels',
  'studioInspector',
  'studioInspectorPhone',
  'activeWorkbenchTab'
]
const forget = () => SIZES.forEach((key) => localStorage.removeItem(key))

const grip = (studio: DevtoolsStudio) =>
  shadow<HTMLElement>(studio, '.inspector-grip')!
const widen = (studio: DevtoolsStudio) => shadow<HTMLElement>(studio, '.widen')
const width = (studio: DevtoolsStudio) =>
  shadow(studio, '.inspector')!.getBoundingClientRect().width

async function drag(studio: DevtoolsStudio, x: number) {
  const before = width(studio)
  // Slow enough to be under way when a divider that has just appeared looks for itself again.
  await $(grip(studio)).dragAndDrop({ x, y: 0 }, { duration: 200 })
  await browser.waitUntil(() => Math.abs(before - x - width(studio)) < 3)
}

// Regression: they had a set width, and their divider was hidden.
describe('the studio with wide panels', () => {
  before(() => browser.setWindowSize(1400, 900))
  beforeEach(forget)
  afterEach(forget)

  it('sizes them by their divider, apart from their other size', async () => {
    const studio = await mountStudio()
    const narrow = width(studio)
    widen(studio)!.click()
    await settle(studio)
    expect(width(studio)).toBeGreaterThan(narrow)
    await drag(studio, 60)
    const wide = width(studio)

    widen(studio)!.click()
    await settle(studio)
    expect(width(studio)).toBeCloseTo(narrow, 0)
    await drag(studio, -20)

    widen(studio)!.click()
    await settle(studio)
    expect(width(studio)).toBeCloseTo(wide, 0)
  })

  it('sizes a comparison, which is wide by itself', async () => {
    const studio = await mountStudio(COMMANDS, FINISHED, {
      selectedTestUid: failing.uid,
      baselines: baselineMap([
        failing.uid,
        preservedAttempt({ testUid: failing.uid })
      ])
    })
    const narrow = width(studio)
    emit(OPEN_DOCK_TAB_EVENT, { label: COMPARE_TAB, whenMounted: true })
    await browser.waitUntil(() => width(studio) > narrow)
    expect(widen(studio)).toBeNull()
    await drag(studio, 60)
  })

  it('gives the room beside a phone to the tests and the panels, and keeps their sizes for phones', async () => {
    const studio = await mountStudio()
    const desktop = width(studio)
    const tree = () => shadow(studio, '.tree')!.getBoundingClientRect().width
    const desktopTree = tree()

    const shown = studio.metadata!
    studio.metadata = {
      ...shown,
      device: { platform: 'ios', name: 'iPhone 17 Pro' }
    }
    await settle(studio)
    expect(width(studio)).toBeGreaterThan(desktop)
    expect(tree()).toBeGreaterThanOrEqual(desktopTree)
    await drag(studio, 40)

    studio.metadata = shown
    await settle(studio)
    expect(width(studio)).toBeCloseTo(desktop, 0)
  })

  // Regression: the browser dragged the page's picture instead, and the resize stopped halfway.
  it('keeps the browser from dragging what lies under a divider', async () => {
    const studio = await mountStudio()
    const press = new MouseEvent('mousedown', { cancelable: true })
    grip(studio).dispatchEvent(press)
    expect(press.defaultPrevented).toBe(true)
  })
})
