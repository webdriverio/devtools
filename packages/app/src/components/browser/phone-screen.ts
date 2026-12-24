// The size and shape of the screen a phone's capture was taken from. Apart from
// what draws the phone, so the layouts can make room for it.

import type { DeviceInfo, ImageSize, Metadata } from '@wdio/devtools-shared'

/** What the phone and its browser draw around a page, each as a share of the page's width. */
export interface PhoneBars {
  top: number
  bottom: number
  address: 'top' | 'bottom'
  /** What the front camera cuts out of the screen. */
  camera?: 'island' | 'dot'
}

// Measured on the devices: an iPhone 17 Pro shows 402x714 of its 402x874 to a
// page, a Pixel 8 412x784 of its 412x915, an iPad Air 820x1082 of its 820x1180.
const IPHONE: PhoneBars = {
  top: 0.154,
  bottom: 0.244,
  address: 'bottom',
  camera: 'island'
}
const ANDROID: PhoneBars = {
  top: 0.258,
  bottom: 0.058,
  address: 'top',
  camera: 'dot'
}
const TABLET: PhoneBars = { top: 0.095, bottom: 0.025, address: 'top' }

/** A page as wide as this is on a tablet. Its height does not tell: a phone's keyboard takes half of that. */
const TABLET_PAGE_WIDTH = 600

/** No phone is narrower than this on its side. */
const SIDEWAYS_WIDTH = 500

/** A page on a phone this short for its width has the keyboard open under it. */
const KEYBOARD_SHAPE = 1.2

/** An app's screen is at least this tall for its width on a phone without a home button. */
const APP_SHAPE = 1.9

/** How tall a phone's screen is for its width. */
const SCREEN_SHAPE = 2.17

/** A screen less tall than this for its width is a tablet's. */
const TABLET_SHAPE = 1.6

/** How far a screenshot's shape may be from the page's and still be one of the page only. */
const SAME_SHAPE = 0.03

/** A phone that has not said its size yet, as it is while its session starts. */
const FIRST_SIZE: Record<DeviceInfo['platform'], ImageSize> = {
  ios: { width: 402, height: 874 },
  android: { width: 412, height: 915 }
}

export const unmeasuredPhone = (device: DeviceInfo): ImageSize =>
  FIRST_SIZE[device.platform]

export function phoneBars(device: DeviceInfo, page: ImageSize): PhoneBars {
  if (page.width >= TABLET_PAGE_WIDTH) {
    return TABLET
  }
  const bars = device.platform === 'ios' ? IPHONE : ANDROID
  const shape = page.height / page.width
  // The page ends where the keyboard begins, which is drawn as room under it.
  return shape < KEYBOARD_SHAPE
    ? { ...bars, bottom: SCREEN_SHAPE - bars.top - shape }
    : bars
}

/** Whether a page is on a phone or tablet lying on its side; a narrow one that is wider than tall is above a keyboard. */
export const isSideways = (page: ImageSize) =>
  page.width > page.height && page.width >= SIDEWAYS_WIDTH

/** Whether a screen, in whatever pixels, is a tablet's. */
export const isTablet = (screen: ImageSize) =>
  screen.height / screen.width < TABLET_SHAPE

/** The screen a page of this size was on. */
export const screenOf = (page: ImageSize, bars: PhoneBars): ImageSize => ({
  width: page.width,
  height: page.height + page.width * (bars.top + bars.bottom)
})

/** The screen a run on a phone fills, as far as its metadata tells; none for a desktop, and for a phone lying on its side, which is drawn as wide as one. */
export function phoneScreen(
  metadata: Pick<Metadata, 'device' | 'viewport' | 'url'> | undefined
): ImageSize | undefined {
  const { device, viewport: page, url } = metadata ?? {}
  if (!device) {
    return undefined
  }
  if (!page?.width || !page.height) {
    return unmeasuredPhone(device)
  }
  if (isSideways(page)) {
    return undefined
  }
  // A trace may not name the page; a phone's screen is taller than what its browser leaves a page.
  const isPage =
    url ||
    (page.width < TABLET_PAGE_WIDTH && page.height / page.width < APP_SHAPE)
  return isPage ? screenOf(page, phoneBars(device, page)) : page
}

/** Whether a picture shows the page alone, and not the whole screen with the phone's own bars. */
export const picturesPageOnly = (picture: ImageSize, page: ImageSize) =>
  Math.abs((picture.height / picture.width) * (page.width / page.height) - 1) <
  SAME_SHAPE
