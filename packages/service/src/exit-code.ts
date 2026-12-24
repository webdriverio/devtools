/**
 * While the finished run waits for its dashboard to be closed, Ctrl-C ends it
 * with the run's own exit code: WebdriverIO's launcher exits non-zero on any
 * interrupt, which reads as a failure after a passing run.
 */
export function keepExitCodeOnInterrupt(exitCode: number): () => void {
  const onInterrupt = () =>
    process.once('exit', () => {
      process.exitCode = exitCode
    })
  // First, because WebdriverIO's own handler exits before a later one runs.
  process.prependListener('SIGINT', onInterrupt)
  return () => process.off('SIGINT', onInterrupt)
}
