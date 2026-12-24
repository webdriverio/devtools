import type { TraceArtifact } from '@wdio/devtools-shared'

const announced = new WeakSet<TraceArtifact>()

/** Tells the user something past the logger, whose level often hides info lines. */
export function say(message: string): void {
  process.stdout.write(`[devtools] ${message}\n`)
}

/** Prints where each kept trace was saved, once each. Call it once the console capture is undone, or the line lands in a later trace's console. */
export function announceTraces(artifacts: TraceArtifact[]): void {
  for (const artifact of artifacts) {
    const { kind, path, retained } = artifact
    if (kind === 'trace' && retained && path && !announced.has(artifact)) {
      announced.add(artifact)
      process.stdout.write(`DevTools trace saved to ${path}\n`)
    }
  }
}
