import { RERUN_SLOT, REUSE_ENV } from '@wdio/devtools-shared'

import { resolveLaunchCommand, shellQuote } from './helpers/launch-command.js'
import { runnerArgv } from './helpers/runner-argv.js'
import { runnerPid } from './helpers/sharedDashboard.js'

// Per-runner CLI flag for filtering by test/scenario name.
const FILTER_FLAGS: Record<string, string> = {
  mocha: '--grep',
  jest: '--testNamePattern',
  vitest: '-t',
  cucumber: '--name'
}

// Aliases of FILTER_FLAGS we strip from the inherited argv. Without this, a
// rerun child's argv carries the previous filter and the next template gets
// `… --testNamePattern "old" --testNamePattern "new"` (matched as joined).
const FILTER_FLAG_ALIASES: Record<string, string[]> = {
  mocha: ['--grep', '-g'],
  jest: ['--testNamePattern', '-t'],
  vitest: ['-t', '--testNamePattern'],
  cucumber: ['--name']
}

// How a runner that starts its own workers is told their number, and the arguments that already say it. Jest's are read
// from the system, which can lose the quotes of a name filter, so a run with one is left as it was launched too.
const WORKER_FLAGS: Record<string, { flag: string; own: RegExp }> = {
  mocha: { flag: '--jobs', own: /^(-j|--jobs)/ },
  jest: {
    flag: '--maxWorkers',
    own: /^(-i|-w|-t|--runInBand|--maxWorkers|--testNamePattern)(=|\d|$)/
  },
  cucumber: { flag: '--parallel', own: /^--parallel(=|$)/ }
}

export class RerunManager {
  #launchCommand: string | undefined
  #detectedRunner: string
  #rerunTemplate?: string

  /** `detectedRunner` is the JS test runner (mocha/jest/cucumber) whose CLI
   *  flag the template replays — not `Metadata.runner`, which names the
   *  adapter. */
  constructor(detectedRunner: string) {
    this.#launchCommand = resolveLaunchCommand()
    this.#detectedRunner = detectedRunner
  }

  configure(template: string | undefined) {
    this.#rerunTemplate = template
  }

  /** Replays the run's command line + runner filter flag; backend swaps in {{testName}} at exec. */
  get rerunTemplate(): string | undefined {
    if (this.#rerunTemplate) {
      return this.#rerunTemplate
    }
    const flag = FILTER_FLAGS[this.#detectedRunner]
    const started = runnerArgv()
    if (!flag || !started) {
      return undefined
    }
    const quoted = this.#stripFilterFlags(started).map(shellQuote).join(' ')
    return `${quoted} ${flag} "{{testName}}"`
  }

  #stripFilterFlags(argv: string[]): string[] {
    const aliases = FILTER_FLAG_ALIASES[this.#detectedRunner] ?? []
    if (aliases.length === 0) {
      return argv
    }
    const out: string[] = []
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i]
      if (aliases.includes(a)) {
        i++
        continue
      }
      if (aliases.some((alias) => a.startsWith(`${alias}=`))) {
        continue
      }
      out.push(a)
    }
    return out
  }

  /** `RunnerOptions.parallelCommand`; undefined for a run that said itself how many it runs at once. */
  get parallelCommand(): string | undefined {
    if (process.env[REUSE_ENV.REUSE] === '1') {
      return process.env[REUSE_ENV.PARALLEL_COMMAND] || undefined
    }
    const started = runnerArgv()
    if (this.#detectedRunner === 'mocha' && runnerPid() === undefined) {
      // One process runs every file, so each of several takes its share: `keepShare`.
      return started?.map(shellQuote).join(' ')
    }
    const workers = WORKER_FLAGS[this.#detectedRunner]
    if (!workers || !started || started.some((arg) => workers.own.test(arg))) {
      return undefined
    }
    return `${started.map(shellQuote).join(' ')} ${workers.flag} ${RERUN_SLOT.parallel}`
  }

  get launchCommand() {
    return this.#launchCommand
  }
}
