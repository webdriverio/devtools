import { wallNow } from '../own-clock.js'
import type { Collector } from './collector.js'

const consoleMethods = ['log', 'info', 'warn', 'error'] as const
export interface ConsoleLogs {
  type: 'log' | 'info' | 'warn' | 'error'
  args: unknown[]
  timestamp: number
  source?: 'browser' | 'test' | 'terminal'
}

export class ConsoleLogCollector implements Collector<ConsoleLogs> {
  #logs: ConsoleLogs[] = []
  constructor() {
    consoleMethods.forEach(this.#consolePatch.bind(this))
  }

  getArtifacts() {
    return this.#logs
  }

  clear(): void {
    this.#logs = []
  }

  #consolePatch(type: (typeof consoleMethods)[number]) {
    const orig = console[type]
    console[type] = (...args) => {
      this.#logs.push({
        timestamp: wallNow(),
        type,
        args
      })
      return orig(...args)
    }
  }
}
