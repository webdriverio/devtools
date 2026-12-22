import type { NativePlatform } from '@wdio/devtools-shared'
import {
  nativeSnapshotFromPageSource,
  type NativeSnapshot
} from '@wdio/devtools-trace/native-snapshot'

/** Keep one parsed tree per session. Identical pixels can hide different accessibility labels. */
export function createNativeSnapshotReader(): typeof nativeSnapshotFromPageSource {
  let last:
    | { source: string; platform?: NativePlatform; snapshot: NativeSnapshot }
    | undefined
  return (source, platform) => {
    if (last && last.platform === platform && last.source === source) {
      return last.snapshot
    }
    const snapshot = nativeSnapshotFromPageSource(source, platform)
    last = snapshot?.elements.length
      ? { source, platform, snapshot }
      : undefined
    return snapshot
  }
}
