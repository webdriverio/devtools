import fs from 'fs'
import path from 'node:path'
import { findTestFileFromStack } from './utils.js'

const isFile = (file: string) =>
  fs.statSync(file, { throwIfNoEntry: false })?.isFile() ?? false

/** The specs a run named one by one, on its command line or as `src_folders` entries, which need not be under a source folder. The one whose path ends as the module does comes first. */
function namedSpecs(
  testFile: string,
  module: string,
  srcFolders: string[]
): string[] {
  const named = [...process.argv.slice(2), ...srcFolders]
    .filter((arg) => path.parse(arg).name === testFile)
    .map((arg) => path.resolve(arg))
    .filter(isFile)
  const endsAsModule = (file: string) =>
    file
      .slice(0, -path.extname(file).length || undefined)
      .replace(/\\/g, '/')
      .endsWith(`/${module}`)
  return [...named.filter(endsAsModule), ...named]
}

/**
 * Resolve a Nightwatch test's `currentTest.module` to an absolute spec-file
 * path on disk. Priority:
 *   1. Walk the runtime stack for a user frame.
 *   2. A cached path from a previous command on the same browser (browserProxy).
 *   3. The specs the run named one by one.
 *   4. Cartesian search across the user's `src_folders` + cwd fallbacks.
 *
 * Used by `beforeEach` to find the file that `extractTestMetadata` should
 * parse for test names + suite/test line numbers. Returns `null` when the
 * file can't be located on disk (source view falls back to "unavailable").
 */
export function resolveSpecFilePath(
  testFile: string,
  modulePath: string | undefined,
  srcFolders: string[],
  cachedPath: string | undefined
): string | null {
  let fullPath: string | null = findTestFileFromStack() || null
  if (!fullPath && cachedPath && cachedPath.includes(testFile)) {
    fullPath = cachedPath
  }
  if (fullPath) {
    return fullPath
  }
  if (!testFile) {
    return null
  }

  const workspaceRoot = process.cwd()
  // `currentTest.module` is relative to a src_folder, e.g. `basic/ecosia`.
  // We try each src_folder + cwd-level fallback. Use `path.resolve` (not
  // `path.join`) so absolute src_folders entries — like
  // `path.resolve(__dirname, 'tests')` from a nightwatch.conf.cjs living
  // outside the package — bypass `workspaceRoot` correctly.
  const normalized = (modulePath || '').replace(/\\/g, '/')
  const inFolder = (folder: string) =>
    normalized
      ? ['.js', '.ts', '.cjs', '.mjs', ''].map((extension) =>
          path.resolve(workspaceRoot, folder, normalized + extension)
        )
      : []
  const possiblePaths = [
    ...namedSpecs(testFile, normalized, srcFolders),
    ...srcFolders.flatMap(inFolder),
    // With several src_folders the module starts with its own folder's name.
    ...srcFolders
      .filter((sf) => normalized.startsWith(`${path.basename(sf)}/`))
      .flatMap((sf) => inFolder(path.dirname(sf))),
    ...inFolder(''),
    path.resolve(workspaceRoot, 'tests', testFile + '.js'),
    path.resolve(workspaceRoot, 'test', testFile + '.js'),
    path.resolve(workspaceRoot, testFile + '.js')
  ]

  return possiblePaths.find(isFile) ?? null
}
