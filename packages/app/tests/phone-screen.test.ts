// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'

import {
  isTablet,
  phoneBars,
  phoneScreen,
  picturesPageOnly,
  screenOf
} from '../src/components/browser/phone-screen.js'

const IPHONE = { platform: 'ios', name: 'iPhone 17 Pro' } as const
const PIXEL = { platform: 'android', name: 'Pixel 8' } as const
const viewport = (width: number, height: number) => ({
  width,
  height,
  offsetLeft: 0,
  offsetTop: 0,
  scale: 1
})

describe('the phone around a page', () => {
  it('adds up to the screen of the device', () => {
    const iphone = { width: 402, height: 714 }
    const pixel = { width: 412, height: 784 }
    const ipad = { width: 820, height: 1082 }
    const height = (
      page: typeof iphone,
      device: typeof IPHONE | typeof PIXEL
    ) => screenOf(page, phoneBars(device, page)).height

    expect(height(iphone, IPHONE)).toBeCloseTo(874, -1)
    expect(height(pixel, PIXEL)).toBeCloseTo(915, -1)
    expect(height(ipad, IPHONE)).toBeCloseTo(1180, -1)
  })

  it('keeps a phone a phone while its keyboard makes the page short', () => {
    const page = { width: 402, height: 334 }
    expect(screenOf(page, phoneBars(IPHONE, page)).height).toBeCloseTo(874, -1)
    expect(
      phoneScreen({ device: IPHONE, viewport: viewport(402, 334), url: 'a:b' })
    ).toBeDefined()
    expect(isTablet({ width: 402, height: 874 })).toBe(false)
    expect(isTablet({ width: 1640, height: 2360 })).toBe(true)
  })

  it('gives a tablet no camera in its screen', () => {
    expect(phoneBars(IPHONE, { width: 820, height: 1082 }).camera).toBe(
      undefined
    )
  })

  it('tells a picture of the page from one of the whole screen', () => {
    const page = { width: 402, height: 714 }
    expect(picturesPageOnly({ width: 1206, height: 2142 }, page)).toBe(true)
    expect(picturesPageOnly({ width: 1206, height: 2622 }, page)).toBe(false)
  })
})

describe('the screen a run fills', () => {
  it('is the page with the bars for a browser, and the capture for an app', () => {
    const app = viewport(402, 874)
    expect(phoneScreen({ device: IPHONE, viewport: app })).toEqual(app)
    expect(
      phoneScreen({
        device: IPHONE,
        viewport: viewport(402, 714),
        url: 'https://example.com'
      })?.height
    ).toBeCloseTo(874, -1)
    expect(
      phoneScreen({ device: IPHONE, viewport: viewport(402, 714) })?.height
    ).toBeCloseTo(874, -1)
  })

  it('is a usual phone until the session tells its size', () => {
    expect(phoneScreen({ device: PIXEL })).toEqual({ width: 412, height: 915 })
  })

  it('is none for a desktop, or a phone lying on its side', () => {
    expect(phoneScreen(undefined)).toBe(undefined)
    expect(phoneScreen({ viewport: viewport(402, 874) })).toBe(undefined)
    expect(phoneScreen({ device: IPHONE, viewport: viewport(874, 402) })).toBe(
      undefined
    )
  })
})
