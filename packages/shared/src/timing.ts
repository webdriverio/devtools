/**
 * Cross-adapter identifier defaults: the canonical TestStats / SuiteStats
 * field defaults, so every adapter produces the same shape on the wire. Each
 * adapter has its own SESSION_TITLE / TEST_NAME placeholder.
 */

export const DEFAULTS_BASE = {
  /** Synthetic capability ID — present on every CommandLog / TestStats. */
  CID: '0-0',
  /** TestStats.retries default — adapters that surface retry counts override. */
  RETRIES: 0,
  /** _duration placeholder for not-yet-finalized stats. */
  DURATION: 0
} as const
