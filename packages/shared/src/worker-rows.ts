/** The connection each live row arrived on. Parallel workers' tests overlap in time, so a row's time alone does not say whose it is. */
const senders = new WeakMap<object, number>()

function remember(row: unknown, worker: number): void {
  if (row && typeof row === 'object') {
    senders.set(row, worker)
  }
}

/** Remembers who sent a message's rows: a list of them, or the one row of a replace. */
export function noteWorker(data: unknown, worker: number | undefined): void {
  if (worker === undefined || !data || typeof data !== 'object') {
    return
  }
  if (Array.isArray(data)) {
    data.forEach((row) => remember(row, worker))
  } else {
    remember((data as { command?: unknown }).command, worker)
  }
}

/** Undefined for a row no live message brought, such as a trace's. */
export function workerOf(row: object | undefined): number | undefined {
  return row && senders.get(row)
}

/** Whether a row came from one of the workers behind `rows`, or behind the `tests` they belong to, for a test may have no row. A row of no known worker belongs to any, and no rows name no worker. */
export function besideWorkersOf(
  rows: readonly (object | undefined)[],
  tests: readonly object[] = []
): (row: object) => boolean {
  const known = tests.map(workerOf).filter((worker) => worker !== undefined)
  const workers = new Set([...rows.map(workerOf), ...known])
  return (row) => {
    const worker = workerOf(row)
    return (
      worker === undefined ||
      !workers.size ||
      workers.has(undefined) ||
      workers.has(worker)
    )
  }
}
