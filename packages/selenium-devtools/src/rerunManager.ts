import { resolveLaunchCommand, shellQuote } from './helpers/launch-command.js'
import { runnerArgv } from './helpers/runner-argv.js'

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

  get launchCommand() {
    return this.#launchCommand
  }
}
