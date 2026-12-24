/**
 * Suite Manager — Nightwatch flavor.
 * Maintains one suite per test file (Nightwatch runs each file independently).
 * Shares the suite factory + state-computation logic with selenium via
 * @wdio/devtools-core's suite-helpers; the storage strategy (Map by file)
 * is Nightwatch-specific and stays here.
 */

import {
  computeSuiteFinalStateStrict,
  computeSuiteRunningState,
  createSuiteStats,
  createTestStats,
  findTestLineInFile,
  stampSuiteEnd
} from '@wdio/devtools-core'
import { DEFAULTS, TEST_STATE } from '../constants.js'
import type { SuiteStats, TestStats } from '../types.js'
import type { TestReporter } from '../reporter.js'
import { generateStableUid } from './utils.js'

export class SuiteManager {
  private currentSuiteByFile = new Map<string, SuiteStats>()

  constructor(private testReporter: TestReporter) {}

  /**
   * Clear execution data when a rerun starts.
   * Resets all cached suites so they're recreated fresh during the new run.
   */
  clearExecutionData() {
    this.currentSuiteByFile.clear()
  }

  /**
   * Get or create suite for a test file
   */
  getOrCreateSuite(
    testFile: string,
    suiteTitle: string,
    fullPath: string | null,
    testNames: string[],
    suiteLine?: number | null,
    testLines?: number[]
  ): SuiteStats {
    if (!this.currentSuiteByFile.has(testFile)) {
      const file = fullPath || testFile
      const suiteStats = createSuiteStats({
        uid: generateStableUid(file, suiteTitle),
        cid: DEFAULTS.CID,
        title: suiteTitle,
        file,
        state: TEST_STATE.PENDING as TestStats['state'],
        callSource:
          suiteLine && fullPath ? `${fullPath}:${suiteLine}` : undefined
      })

      // Create test entries with pending state
      for (let idx = 0; idx < testNames.length; idx++) {
        const testLine = fullPath ? testLines?.[idx] : undefined
        suiteStats.tests.push(
          this.#pendingTest(suiteStats, testNames[idx]!, testLine)
        )
      }

      this.currentSuiteByFile.set(testFile, suiteStats)
      this.testReporter.onSuiteStart(suiteStats)
    }

    return this.currentSuiteByFile.get(testFile)!
  }

  #pendingTest(
    suite: SuiteStats,
    title: string,
    line: number | null | undefined
  ): TestStats {
    const fullTitle = `${suite.title} ${title}`
    const test = createTestStats({
      uid: generateStableUid(suite.file, fullTitle),
      cid: DEFAULTS.CID,
      title,
      fullTitle,
      file: suite.file,
      parent: suite.uid,
      state: TEST_STATE.PENDING as TestStats['state'],
      callSource: line ? `${suite.file}:${line}` : undefined
    })
    // The dashboard adds a test it did not know at the end; its line says where it belongs.
    return line ? { ...test, order: line } : test
  }

  /** Add a test only the run could name, such as one made in a loop, before those still to run. */
  addTest(suite: SuiteStats, title: string): TestStats {
    const test = this.#pendingTest(
      suite,
      title,
      findTestLineInFile(suite.file, title)
    )
    const next = suite.tests.findIndex(
      (t) => typeof t !== 'string' && t.state === TEST_STATE.PENDING
    )
    suite.tests.splice(next < 0 ? suite.tests.length : next, 0, test)
    return test
  }

  /**
   * Get suite for a test file
   */
  getSuite(testFile: string): SuiteStats | undefined {
    return this.currentSuiteByFile.get(testFile)
  }

  /**
   * Mark suite as running.
   * Clears `end` so that the `finalizeSuite` guard (`if (suite.end) return`)
   * does not skip re-finalization during a rerun.
   */
  markSuiteAsRunning(suite: SuiteStats): void {
    suite.state = TEST_STATE.RUNNING
    suite.end = null
    this.testReporter.updateSuites()
  }

  /**
   * Update suite state from current children without marking it as ended.
   * Used during Cucumber runs to keep the feature-level suite state fresh.
   */
  finalizeSuiteState(suite: SuiteStats): void {
    suite.state = computeSuiteRunningState(suite)
    this.testReporter.updateSuites()
  }

  /**
   * Finalize suite with test results
   */
  finalizeSuite(suite: SuiteStats): void {
    if (suite.end) {
      return
    }
    stampSuiteEnd(suite)
    suite.state = computeSuiteFinalStateStrict(suite)
    this.testReporter.onSuiteEnd(suite)
  }

  /**
   * Get all suites
   */
  getAllSuites(): Map<string, SuiteStats> {
    return this.currentSuiteByFile
  }
}
