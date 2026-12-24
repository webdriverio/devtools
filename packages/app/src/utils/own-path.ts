const TRACE_FILE = /(^|\/)trace\.zip$/i

/** Cuts each of `all` to its own part: without the folders they all share, nor a per-test `trace.zip`'s own name. */
export function ownPaths(all: readonly string[]): (path: string) => string {
  const folders = all.map((path) => path.split('/').slice(0, -1))
  const [first = []] = folders
  let shared = 0
  while (
    shared < first.length &&
    folders.every((parts) => parts[shared] === first[shared])
  ) {
    shared++
  }
  return (path) => {
    const own = path.split('/').slice(shared).join('/')
    return own.replace(TRACE_FILE, '') || own
  }
}
