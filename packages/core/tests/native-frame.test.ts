import { describe, expect, it } from 'vitest'
import { TraceType } from '@wdio/devtools-shared'
import { createNativeSnapshotReader } from '../src/native-snapshot-reader.js'
import { SessionCapturerBase } from '../src/session-capturer.js'

const source =
  '<hierarchy><android.widget.Button text="Back" content-desc="Go back" clickable="true" enabled="true" displayed="true" bounds="[100,200][300,400]"/></hierarchy>'

describe('native source reuse', () => {
  it('keeps only the latest source and checks non-visual changes', () => {
    const read = createNativeSnapshotReader()
    const first = read(source, 'android')
    expect(first?.elements.length).toBeGreaterThan(0)
    expect(read(source, 'android')).toBe(first)
    const updated = read(source.replace('Go back', 'Previous'), 'android')
    expect(updated?.snapshotText).toContain('Previous')
    expect(updated?.elements).not.toEqual(first?.elements)
    expect(read(source, 'android')).not.toBe(first)
  })

  it('does not reuse a tree across platforms or keep an incomplete tree', () => {
    const read = createNativeSnapshotReader()
    const first = read(source, 'android')
    expect(read(source, 'ios')).not.toBe(first)
    const empty = read('<hierarchy/>', 'android')
    expect(empty?.elements).toEqual([])
    expect(read('<hierarchy/>', 'android')).not.toBe(empty)
  })

  it('clears the reader for a webview and starts fresh on a new session', () => {
    class Capturer extends SessionCapturerBase {}
    const cap = new Capturer()
    cap.metadata = {
      type: TraceType.Testrunner,
      capabilities: { platformName: 'Android', 'appium:app': '/app.apk' },
      sessionId: 'first'
    }
    const first = cap.nativeApp?.parsePageSource
    expect(first).toBeTypeOf('function')
    cap.resetTestCapture()
    expect(cap.nativeApp?.parsePageSource).toBe(first)
    cap.currentContext = 'WEBVIEW_1'
    expect(cap.nativeApp?.parsePageSource).toBeUndefined()
    cap.currentContext = 'NATIVE_APP'
    const native = cap.nativeApp?.parsePageSource
    expect(native).not.toBe(first)
    cap.metadata.sessionId = 'second'
    expect(cap.nativeApp?.parsePageSource).not.toBe(native)
  })
})
