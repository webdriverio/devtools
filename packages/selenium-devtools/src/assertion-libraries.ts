import path from 'node:path'
import type { AssertionSink } from './assertion-scope.js'
import { captureChaiFrom } from './chai-capture.js'
import { captureGlobalExpect } from './expect-capture.js'

// At load, and again per spec directory, which in a monorepo can resolve another copy of chai.
export function captureAssertionLibraries(sink: AssertionSink): {
  forSpecFile: (file: string | undefined) => void
} {
  captureGlobalExpect(sink)
  captureChaiFrom(process.cwd(), sink)
  return {
    forSpecFile: (file) => {
      captureGlobalExpect(sink)
      if (file) {
        captureChaiFrom(path.dirname(file), sink)
      }
    }
  }
}
