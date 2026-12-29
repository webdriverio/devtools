import { fork } from 'node:child_process'

import { runnerArgv, shareRunnerArgv } from '../../src/helpers/runner-argv.js'

if (process.send) {
  process.stdout.write(JSON.stringify(runnerArgv()))
  process.disconnect?.()
} else {
  for (const name of ['JEST_WORKER_ID', 'VITEST_POOL_ID']) {
    delete process.env[name]
  }
  if (process.env.SHARE) {
    shareRunnerArgv()
  }
  fork(process.argv[1], ['worker'], {
    env: { ...process.env, MOCHA_WORKER_ID: '0' }
  })
}
