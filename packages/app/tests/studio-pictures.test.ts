import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { pictureOf, Pictures } from '../src/components/studio/pictures.js'

const picture = (name: number) => ({ base64: btoa(`picture ${name}`) })

describe('Pictures', () => {
  let made = 0
  const urls = new Set<string>()

  beforeEach(() => {
    made = 0
    urls.clear()
    vi.stubGlobal('createImageBitmap', async () => {
      made++
      return { width: 16, height: 10, close() {} }
    })
    vi.stubGlobal(
      'OffscreenCanvas',
      class {
        getContext() {
          return null
        }
        async convertToBlob() {
          return new Blob([])
        }
      }
    )
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const url = `blob:${urls.size}-${Math.random()}`
      urls.add(url)
      return url
    })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => {
      urls.delete(url)
    })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('makes each picture once, however often it is asked for', async () => {
    const pictures = new Pictures(() => {})
    pictures.get(picture(1))
    pictures.get(picture(1))
    await vi.waitFor(() => expect(pictures.get(picture(1))).toBeDefined())
    expect(made).toBe(1)
  })

  it('lets go of the ones not used for longest', async () => {
    const pictures = new Pictures(() => {})
    for (let i = 0; i < 100; i++) {
      pictures.get(picture(i))
    }
    await vi.waitFor(() => expect(urls.size).toBe(100))
    pictures.get(picture(0))
    pictures.get(picture(100))
    await vi.waitFor(() => expect(pictures.get(picture(100))).toBeDefined())

    expect(urls.size).toBe(100)
    expect(pictures.get(picture(0))).toBeDefined()
    expect(pictures.get(picture(1))).toBeUndefined()
  })

  it('keeps nothing that was still being made when it was cleared', async () => {
    const pictures = new Pictures(() => {})
    Array.from({ length: 4 }, (_, i) => pictures.get(picture(i)))
    pictures.clear()
    await vi.waitFor(() => expect(made).toBe(4))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(urls.size).toBe(0)
  })
})

describe('pictureOf', () => {
  const frames = [
    { timestamp: 0, entry: 'blank' },
    { timestamp: 460, entry: 'login' }
  ]
  const open = { command: 'url', args: [], timestamp: 400, callId: 'a' }

  // Regression: the first page of a trace was drawn blank, for the frame before the page had loaded was nearer.
  it('is the one that was taken for the action, not the frame before it', () => {
    expect(pictureOf(open, frames, { a: { entry: 'login' } })).toEqual({
      entry: 'login'
    })
    expect(pictureOf(open, frames)).toEqual({ entry: 'blank' })
  })

  it("is a live command's own screenshot", () => {
    expect(pictureOf({ ...open, screenshot: 'shot' })).toEqual({
      base64: 'shot'
    })
    expect(pictureOf(open)).toBeUndefined()
  })
})
