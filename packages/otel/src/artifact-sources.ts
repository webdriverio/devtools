import path from 'node:path'
import { parseTraceZip } from '@wdio/devtools-trace/trace-reader'
import type { TracePlayerData } from '@wdio/devtools-shared'

export function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function withTrailingSlash(url: string): string {
  return url.endsWith('/') ? url : `${url}/`
}

/** The path of `file` under `dir`, or undefined when it is `dir` itself or resolves outside it. */
export function relativeWithin(dir: string, file: string): string | undefined {
  const relative = path.relative(dir, file)
  return relative === '' ||
    path.isAbsolute(relative) ||
    relative.split(path.sep).includes('..')
    ? undefined
    : relative
}

export function artifactUrlFor(
  dir: string,
  zipPath: string,
  base: string,
  warn: (message: string) => void
): string | undefined {
  const relative = relativeWithin(dir, zipPath)
  if (relative === undefined) {
    warn(
      `no artifact URL for ${zipPath}: the zip is outside the manifest directory ${dir}, so it cannot be addressed under --artifact-base-url`
    )
    return undefined
  }
  const url = new URL(base)
  const { search, hash } = url
  url.search = ''
  url.hash = ''
  const artifact = new URL(
    relative.split(path.sep).map(encodeURIComponent).join('/'),
    withTrailingSlash(url.href)
  )
  artifact.search = search
  artifact.hash = hash
  return artifact.href
}

interface ZipReader {
  read: (zipPath: string, dir: string) => TracePlayerData | undefined
  unreadable: () => string[]
}

interface ZipReaderInput {
  loadZip: (zipPath: string) => Uint8Array
  realpath: (target: string) => string
  warn: (message: string) => void
}

// A symlink in the manifest folder can point outside it, so the real paths are compared too; a missing zip throws here.
function containedRealPath(
  dir: string,
  zipPath: string,
  realpath: (target: string) => string
): string | undefined {
  if (relativeWithin(dir, zipPath) === undefined) {
    return undefined
  }
  const real = realpath(zipPath)
  return relativeWithin(realpath(dir), real) === undefined ? undefined : real
}

/** An unreadable zip, or one outside `dir`, warns and is listed by `unreadable()`; its test's actions are skipped. */
export function zipReader({
  loadZip,
  realpath,
  warn
}: ZipReaderInput): ZipReader {
  const failed = new Set<string>()
  return {
    read(zipPath, dir) {
      try {
        const real = containedRealPath(dir, zipPath, realpath)
        if (real === undefined) {
          warn(
            `skipped the actions in ${zipPath}: the zip is outside the manifest directory ${dir}, so it is not read`
          )
          failed.add(zipPath)
          return undefined
        }
        return parseTraceZip(loadZip(real))
      } catch (error) {
        warn(
          `skipped the actions in ${zipPath}, which could not be read: ${describe(error)}`
        )
        failed.add(zipPath)
        return undefined
      }
    },
    unreadable: () => [...failed]
  }
}
