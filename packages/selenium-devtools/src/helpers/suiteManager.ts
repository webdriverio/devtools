import {
  computeSuiteFinalStatePermissive,
  createSuiteStats,
  stampSuiteEnd
} from '@wdio/devtools-core'
import { DEFAULTS } from '../constants.js'
import type { SuiteStats } from '../types.js'
import type { TestReporter } from '../reporter.js'
import { generateStableUid } from './utils.js'

// A root per file and top-level describe or feature; tests append to currentParent, the open scenario or rootSuite.
export class SuiteManager {
  private roots: SuiteStats[] = []
  private rootSuite: SuiteStats | null = null
  private currentParent: SuiteStats | null = null

  constructor(private testReporter: TestReporter) {}

  getOrCreateRootSuite(file: string, title: string): SuiteStats {
    return this.rootSuite ?? this.#openRoot(file, title)
  }

  /** A root that holds nothing yet takes the title instead: the run opened it before it knew its suite. */
  enterRootSuite(file: string, title: string, callSource?: string): void {
    const current = this.rootSuite
    const known = this.roots.find((r) => r.file === file && r.title === title)
    const empty = current?.tests.length === 0 && current.suites.length === 0
    if (current && empty && !known) {
      // Keyed as #openRoot would key it, or a rerun of another suite adopting it takes this suite's uid.
      current.uid = generateStableUid(file, title)
      current.file = file
      this.setRootSuiteTitle(title, callSource)
      return
    }
    if (current && known === current) {
      this.setRootSuiteTitle(title, callSource)
      return
    }
    this.#endRoot(current)
    const root = known ?? this.#openRoot(file, title)
    if (root.end) {
      root.end = null
      root.state = 'running'
    }
    root.callSource = callSource ?? root.callSource
    this.rootSuite = root
    this.currentParent = root
  }

  #openRoot(file: string, title: string): SuiteStats {
    const suite = createSuiteStats({
      uid: generateStableUid(file, title),
      cid: DEFAULTS.CID,
      title,
      file
    })
    this.roots.push(suite)
    this.rootSuite = suite
    this.currentParent = suite
    return suite
  }

  /** Publishes the root in progress once it holds something: the dashboard keeps every suite it is sent. */
  publishRoot(): void {
    const root = this.rootSuite
    if (root && !this.testReporter.report.some((s) => s.uid === root.uid)) {
      this.testReporter.onSuiteStart(root)
    }
  }

  #endRoot(root: SuiteStats | null): void {
    if (!root || root.end) {
      return
    }
    stampSuiteEnd(root)
    root.state = computeSuiteFinalStatePermissive(root)
    this.testReporter.onSuiteEnd(root)
  }

  getRootSuite(): SuiteStats | null {
    return this.rootSuite
  }

  getRootSuites(): SuiteStats[] {
    return this.roots
  }

  /** Where new tests are appended — root suite, or the open scenario sub-suite. */
  getCurrentParent(): SuiteStats | null {
    return this.currentParent ?? this.rootSuite
  }

  /** Open a Cucumber scenario as a sub-suite; steps attach until endScenarioSuite. */
  startScenarioSuite(
    name: string,
    file: string,
    callSource?: string,
    featureFile?: string
  ): SuiteStats | null {
    if (!this.rootSuite) {
      return null
    }
    const sub = createSuiteStats({
      uid: generateStableUid(file, `${this.rootSuite.uid}::${name}`),
      cid: DEFAULTS.CID,
      title: name,
      file,
      callSource,
      featureFile,
      // Without `parent`, the dashboard's `!suite.parent` filter renders this
      // sub-suite at the root too, duplicating it next to the feature.
      parent: this.rootSuite.uid
    })
    this.rootSuite.suites = this.rootSuite.suites ?? []
    this.rootSuite.suites.push(sub)
    this.currentParent = sub
    this.publishRoot()
    this.testReporter.onSuiteStart(sub)
    return sub
  }

  endScenarioSuite(state: SuiteStats['state']): void {
    const cur = this.currentParent
    if (!cur || cur === this.rootSuite || cur.end) {
      return
    }
    stampSuiteEnd(cur)
    cur.state = state
    this.testReporter.onSuiteEnd(cur)
    this.currentParent = this.rootSuite
  }

  setRootSuiteTitle(title: string, callSource?: string): void {
    if (!this.rootSuite) {
      return
    }
    let changed = false
    if (title && this.rootSuite.title !== title) {
      this.rootSuite.title = title
      this.rootSuite.fullTitle = title
      changed = true
    }
    if (callSource && this.rootSuite.callSource !== callSource) {
      this.rootSuite.callSource = callSource
      changed = true
    }
    if (changed) {
      this.testReporter.updateSuites()
    }
  }

  finalize(): void {
    this.roots.forEach((root) => this.#endRoot(root))
  }

  reset(): void {
    this.roots = []
    this.rootSuite = null
    this.currentParent = null
  }
}
