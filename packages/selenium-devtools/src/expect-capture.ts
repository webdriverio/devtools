import {
  captureGlobalExpect as captureGlobalExpectWith,
  wrapExpect as wrapExpectWith,
  type AssertionSink,
  type ExpectFn
} from '@wdio/devtools-core'
import { resolveAssertTarget } from './assertPatcher.js'

export function captureGlobalExpect(sink: AssertionSink): boolean {
  return captureGlobalExpectWith(sink, resolveAssertTarget)
}

export function wrapExpect(expectFn: ExpectFn, sink: AssertionSink): ExpectFn {
  return wrapExpectWith(expectFn, sink, resolveAssertTarget)
}
