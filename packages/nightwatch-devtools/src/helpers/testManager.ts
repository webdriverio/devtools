import { stampTestEnd } from '@wdio/devtools-core'
import { TEST_STATE, DEFAULTS } from '../constants.js'
import {
  type TestStats,
  type SuiteStats,
  type NightwatchCurrentTest,
  type NightwatchTestCase
} from '../types.js'
import { readOutcome } from './utils.js'
import { findRunningTest, isListed } from './runningTest.js'
import type { TestReporter } from '../reporter.js'

/** What Nightwatch told of a spec by its end. */
interface SuiteRun {
  ran: string[]
  /** Not run after a failure. */
  leftOut: string[]
}

export class TestManager {
  private processedTests = new Map<string, Set<string>>()
  private lastKnownTestName: string | null = null
  private runs = new WeakMap<SuiteStats, SuiteRun>()

  constructor(
    private testReporter: TestReporter,
    /** Stamps a test's resolved terminal state onto the retry ledger. */
    private recordOutcome?: (
      uid: string,
      state: TestStats['state'],
      error?: TestStats['error']
    ) => void,
    /** Opens an attempt for a test starting on its first command; `specFile` enables spec-scoped retention. */
    private recordAttempt?: (uid: string, specFile?: string) => number,
    /** Takes in the test of a first command: its title may not be spelled out in the source. */
    private adoptTest?: (suite: SuiteStats, title: string) => void
  ) {}

  /**
   * Update test state and report to UI
   */
  updateTestState(
    test: TestStats,
    state: TestStats['state'],
    endTime?: Date,
    duration?: number
  ): void {
    test.state = state
    if (endTime) {
      test.end = endTime
    }
    if (duration !== undefined) {
      test._duration = duration
    }

    if (state === TEST_STATE.PASSED) {
      this.testReporter.onTestEnd(test)
    } else if (state === TEST_STATE.FAILED) {
      this.testReporter.onTestEnd(test)
    } else if (state === TEST_STATE.RUNNING) {
      this.testReporter.onTestStart(test)
    }

    if (state !== TEST_STATE.RUNNING) {
      this.testReporter.onTestEnd(test)
      this.recordOutcome?.(test.uid, state, test.error)
    }
  }

  /**
   * Find test in suite by title
   */
  findTestInSuite(suite: SuiteStats, testTitle: string): TestStats | undefined {
    return suite.tests.find(
      (t): t is TestStats => typeof t !== 'string' && t.title === testTitle
    )
  }

  /**
   * Mark test as processed to avoid duplicate reporting
   */
  markTestAsProcessed(testFile: string, testTitle: string): void {
    if (!this.processedTests.has(testFile)) {
      this.processedTests.set(testFile, new Set())
    }
    this.processedTests.get(testFile)!.add(testTitle)
  }

  /**
   * Check if test has been processed
   */
  isTestProcessed(testFile: string, testTitle: string): boolean {
    return this.processedTests.get(testFile)?.has(testTitle) ?? false
  }

  /**
   * Get processed tests for a file
   */
  getProcessedTests(testFile: string): Set<string> {
    return this.processedTests.get(testFile) || new Set()
  }

  /**
   * Detect test boundary and finalize previous test if needed
   * Returns the current test name
   */
  detectTestBoundary(currentNightwatchTest: NightwatchCurrentTest): string {
    const currentTestName = currentNightwatchTest?.name || DEFAULTS.TEST_NAME

    // If test name changed, finalize previous test
    if (
      this.lastKnownTestName &&
      currentTestName !== this.lastKnownTestName &&
      currentTestName !== DEFAULTS.TEST_NAME
    ) {
      const testFile =
        currentNightwatchTest.module?.split('/').pop() || DEFAULTS.FILE_NAME
      const currentSuite = this.testReporter.getCurrentSuite()

      if (currentSuite) {
        const prevTest = this.findTestInSuite(
          currentSuite,
          this.lastKnownTestName
        )
        if (prevTest && prevTest.state === TEST_STATE.RUNNING) {
          const prevTestCase =
            currentNightwatchTest.results?.testcases?.[this.lastKnownTestName]

          if (prevTestCase) {
            const testState = readOutcome(prevTest, prevTestCase)
            this.updateTestState(
              prevTest,
              testState,
              new Date(),
              parseFloat(prevTestCase.time || '0') * 1000
            )
            this.markTestAsProcessed(testFile, this.lastKnownTestName)
          }
        }
      }
    }

    // Update last known test name
    if (currentTestName !== DEFAULTS.TEST_NAME) {
      this.lastKnownTestName = currentTestName
    }

    return currentTestName
  }

  /**
   * The registered test for the testcase Nightwatch reports as running, read
   * from live `browser.currentTest` state rather than from a hook — the only
   * per-`it` signal the BDD interface gives a plugin (see ./runningTest.ts).
   * Synchronous by construction: the command path resolves a row's test on the
   * invocation stack, where an await would reorder capture.
   */
  runningTest(
    currentTest: NightwatchCurrentTest | undefined
  ): TestStats | undefined {
    return findRunningTest(this.testReporter.getCurrentSuite(), currentTest)
  }

  /**
   * Start a pending test if this is its first command
   */
  startTestIfPending(currentTestName: string): void {
    if (
      currentTestName === DEFAULTS.TEST_NAME ||
      this.lastKnownTestName !== currentTestName
    ) {
      return
    }

    const currentSuite = this.testReporter.getCurrentSuite()
    if (!currentSuite) {
      return
    }

    this.adoptTest?.(currentSuite, currentTestName)
    const test = this.findTestInSuite(currentSuite, currentTestName)
    if (test && test.state === TEST_STATE.PENDING) {
      test.retries = this.recordAttempt?.(test.uid, currentSuite.file) ?? 0
      test.start = new Date()
      test.end = null
      this.updateTestState(test, TEST_STATE.RUNNING as TestStats['state'])
    }
  }

  noteRun(suite: SuiteStats, run: SuiteRun): void {
    this.runs.set(suite, run)
  }

  /** The tests a failure kept from running which the source does not spell out. */
  unlistedTests(suite: SuiteStats): string[] {
    return (this.runs.get(suite)?.leftOut ?? []).filter(
      (title) => !isListed(suite, title)
    )
  }

  /** It was started by a guess, and Nightwatch ran others. */
  #neverRan(suite: SuiteStats, { title }: TestStats): boolean {
    const ran = this.runs.get(suite)?.ran ?? []
    return ran.length > 0 && !ran.includes(title)
  }

  /**
   * Finalize all incomplete tests in a suite
   */
  finalizeSuiteTests(
    suite: SuiteStats,
    testcases: Record<string, NightwatchTestCase>
  ): void {
    suite.tests.forEach((entry) => {
      if (typeof entry === 'string') {
        return
      }
      const test = entry
      if (test.state === TEST_STATE.RUNNING && this.#neverRan(suite, test)) {
        this.updateTestState(test, TEST_STATE.SKIPPED, new Date(), 0)
      } else if (test.state === TEST_STATE.RUNNING && test.start) {
        // Test was started but never finished - assume passed
        test.state = TEST_STATE.PASSED
        stampTestEnd(test)
        this.updateTestState(test, TEST_STATE.PASSED as TestStats['state'])
      } else if (test.state === TEST_STATE.PENDING) {
        // `testcases` are the last spec file's, which can hold a test of the same name.
        const leftOut = this.runs.get(suite)?.leftOut?.includes(test.title)
        const testcase = leftOut ? undefined : testcases[test.title]
        if (testcase) {
          const testState = readOutcome(test, testcase)
          test.start = test.start || new Date()
          this.updateTestState(
            test,
            testState,
            new Date(),
            parseFloat(testcase.time || '0') * 1000
          )
        } else {
          // Test never ran - mark as skipped
          this.updateTestState(
            test,
            TEST_STATE.SKIPPED as TestStats['state'],
            new Date(),
            0
          )
        }
      }
    })
  }

  /**
   * Reset internal state for new test files
   */
  reset(): void {
    this.lastKnownTestName = null
  }
}
