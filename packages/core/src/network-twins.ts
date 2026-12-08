import {
  isNetworkTwin,
  isRedirectHop,
  NETWORK_TWIN_TOLERANCE_MS,
  networkRowStart,
  pageCallBodies,
  redirectAnsweredAt,
  redirectKeepsBody,
  redirectTarget,
  type NetworkRequest
} from '@wdio/devtools-shared'

/** Bounds each map; a pair is decided within a second of its start, so old entries are never matched again. */
const MAX_TRACKED_TWINS = 2000

type Bodies = Pick<NetworkRequest, 'requestBody' | 'responseBody'>

interface TwinLink {
  /** The id the merged row is listed under: the driver's own, or the page row's when that was listed first. */
  rowId: string
  bodies: Bodies
  /** The driver's latest row, so a link that loses its response body to a later hop can be listed again without it. */
  row: NetworkRequest
  /** Set once this redirect has handed its bodies to its next hop, which it does only once. */
  passedOn?: boolean
}

interface AwaitingHop {
  link: TwinLink
  /** The URL its next hop will request, kept so each new row is checked without parsing its Location again. */
  target: string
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

const listed = (link: TwinLink): NetworkRequest => ({
  ...link.row,
  ...link.bodies,
  id: link.rowId
})

/**
 * Lists a fetch/XHR once when the driver and the page's patch both report it: the driver's row with the page's bodies.
 * A redirected call is one page row but a driver row per hop: the hop it was sent as takes the request body, and the
 * hop that answered it, at the end of the chain, the response body.
 */
export class NetworkTwinLinker {
  #links = new Map<string, TwinLink>()
  #unpairedDrivers = new Map<string, NetworkRequest>()
  #lonePages = new Map<string, LonePage>()
  /** Redirects with bodies to pass on whose next hop is not seen yet, by driver id. */
  #awaitingHop = new Map<string, AwaitingHop>()

  /** BiDi re-sends its row on the response, so a link is kept by driver id and applied every time; rows it changes are returned with it. */
  resolveDriver(row: NetworkRequest): NetworkRequest[] {
    const known = this.#links.get(row.id)
    if (known) {
      known.row = row
      return this.#settle(known)
    }
    const lone = nearest(
      this.#lonePages.values(),
      (candidate) => isNetworkTwin(candidate.row, row),
      (candidate) => candidate.row.timestamp,
      networkRowStart(row)
    )
    if (lone) {
      this.#lonePages.delete(lone.row.id)
      return this.#link(lone.listed ? lone.row.id : row.id, lone.row, row)
    }
    remember(this.#unpairedDrivers, row.id, row)
    const holder = this.#awaitingHolderOf(row)
    const rows = holder ? this.#settle(holder) : []
    return this.#links.has(row.id) ? rows : [row, ...rows]
  }

  /** A page fetch/XHR row folds into its driver rows; with none yet it is listed alone, or held while a driver serves. */
  resolvePage(row: NetworkRequest, listAlone: boolean): NetworkRequest[] {
    const driver = nearest(
      this.#unpairedDrivers.values(),
      (candidate) => isNetworkTwin(row, candidate),
      networkRowStart,
      row.timestamp
    )
    if (!driver) {
      remember(this.#lonePages, row.id, { row, listed: listAlone })
      return listAlone ? [row] : []
    }
    this.#unpairedDrivers.delete(driver.id)
    return this.#link(driver.id, row, driver)
  }

  #link(
    rowId: string,
    page: NetworkRequest,
    driver: NetworkRequest
  ): NetworkRequest[] {
    const link = { rowId, bodies: pageCallBodies(page), row: driver }
    remember(this.#links, driver.id, link)
    return this.#settle(link)
  }

  /** Of the redirects waiting on this row's URL, the one answered nearest its start: concurrent calls can redirect to one URL. */
  #awaitingHolderOf(row: NetworkRequest): TwinLink | undefined {
    const start = networkRowStart(row)
    for (const [id, { link }] of this.#awaitingHop) {
      if (start - redirectAnsweredAt(link.row) > NETWORK_TWIN_TOLERANCE_MS) {
        this.#awaitingHop.delete(id)
      }
    }
    return nearest(
      this.#awaitingHop.values(),
      ({ link, target }) => target === row.url && isRedirectHop(link.row, row),
      ({ link }) => redirectAnsweredAt(link.row),
      start
    )?.link
  }

  /** Passes the bodies down the redirect chain to each hop already seen, and lists every link it touched. */
  #settle(link: TwinLink): NetworkRequest[] {
    const touched = [link]
    let holder = link
    for (let next = this.#nextHop(holder); next; next = this.#nextHop(holder)) {
      this.#awaitingHop.delete(holder.row.id)
      holder.passedOn = true
      this.#unpairedDrivers.delete(next.id)
      const { requestBody, responseBody } = holder.bodies
      const hop = {
        rowId: next.id,
        bodies: pageCallBodies({
          requestBody: redirectKeepsBody(holder.row) ? requestBody : undefined,
          responseBody
        }),
        row: next
      }
      holder.bodies = pageCallBodies({ requestBody })
      remember(this.#links, next.id, hop)
      touched.push(hop)
      holder = hop
    }
    const target = this.#passesTo(holder)
    if (target !== undefined) {
      remember(this.#awaitingHop, holder.row.id, { link: holder, target })
    }
    return touched.map(listed)
  }

  /** Where a redirect with a body to pass on sends its next hop: its response body, or the request body the redirect re-sends. */
  #passesTo(holder: TwinLink): string | undefined {
    const { requestBody, responseBody } = holder.bodies
    const carries =
      responseBody !== undefined ||
      (requestBody !== undefined && redirectKeepsBody(holder.row))
    return carries && !holder.passedOn ? redirectTarget(holder.row) : undefined
  }

  #nextHop(holder: TwinLink): NetworkRequest | undefined {
    if (this.#passesTo(holder) === undefined) {
      return undefined
    }
    return nearest(
      this.#unpairedDrivers.values(),
      (candidate) => isRedirectHop(holder.row, candidate),
      networkRowStart,
      redirectAnsweredAt(holder.row)
    )
  }
}
