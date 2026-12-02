import {
  isNetworkTwin,
  pageCallBodies,
  type NetworkRequest
} from '@wdio/devtools-shared'

/** Bounds each map; a pair is decided within a second of its start, so old entries are never matched again. */
const MAX_TRACKED_TWINS = 2000

interface TwinLink {
  /** The id the merged row is listed under: the driver's own, or the page row's when that was listed first. */
  rowId: string
  bodies: Pick<NetworkRequest, 'requestBody' | 'responseBody'>
}

interface LonePage {
  row: NetworkRequest
  listed: boolean
}

function remember<K, V>(map: Map<K, V>, key: K, value: V): void {
  map.set(key, value)
  if (map.size > MAX_TRACKED_TWINS) {
    map.delete(map.keys().next().value as K)
  }
}

function nearest<T>(
  candidates: Iterable<T>,
  matches: (candidate: T) => boolean,
  startOf: (candidate: T) => number,
  start: number
): T | undefined {
  let best: T | undefined
  let gap = Number.POSITIVE_INFINITY
  for (const candidate of candidates) {
    const delta = Math.abs(startOf(candidate) - start)
    if (delta < gap && matches(candidate)) {
      best = candidate
      gap = delta
    }
  }
  return best
}

/** Lists a fetch/XHR once when the driver and the page's patch both report it: the driver's row with the page's bodies. */
export class NetworkTwinLinker {
  #links = new Map<string, TwinLink>()
  #unpairedDrivers = new Map<string, NetworkRequest>()
  #lonePages = new Map<string, LonePage>()

  /** BiDi re-sends its row on the response, so a link is kept by driver id and applied every time. */
  resolveDriver(row: NetworkRequest): NetworkRequest {
    const known = this.#links.get(row.id)
    if (known) {
      return { ...row, ...known.bodies, id: known.rowId }
    }
    const lone = nearest(
      this.#lonePages.values(),
      (candidate) => isNetworkTwin(candidate.row, row),
      (candidate) => candidate.row.timestamp,
      row.wallTime ?? row.timestamp
    )
    if (!lone) {
      remember(this.#unpairedDrivers, row.id, row)
      return row
    }
    this.#lonePages.delete(lone.row.id)
    const link = {
      rowId: lone.listed ? lone.row.id : row.id,
      bodies: pageCallBodies(lone.row)
    }
    remember(this.#links, row.id, link)
    return { ...row, ...link.bodies, id: link.rowId }
  }

  /** A page fetch/XHR row folds into its driver row; with none yet it is listed alone, or held while a driver serves. */
  resolvePage(
    row: NetworkRequest,
    listAlone: boolean
  ): NetworkRequest | undefined {
    const driver = nearest(
      this.#unpairedDrivers.values(),
      (candidate) => isNetworkTwin(row, candidate),
      (candidate) => candidate.wallTime ?? candidate.timestamp,
      row.timestamp
    )
    if (!driver) {
      remember(this.#lonePages, row.id, { row, listed: listAlone })
      return listAlone ? row : undefined
    }
    this.#unpairedDrivers.delete(driver.id)
    const link = { rowId: driver.id, bodies: pageCallBodies(row) }
    remember(this.#links, driver.id, link)
    return { ...driver, ...link.bodies }
  }
}
