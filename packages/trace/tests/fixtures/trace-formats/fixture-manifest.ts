/** What a fixture zip held when it was reduced, counted from its raw entries rather than through the reader under test. */
export interface TraceFormatManifest {
  source: string
  runner?: string
  browserName?: string
  commands: {
    count: number
    failed: number
    titles: string[]
    withSnapshotText: number
    withCallSource: number
  }
  consoleLogs: number
  networkRequests: {
    count: number
    urls: string[]
    /** URLs of the rows the writer marked `_inFlight` (#621): no answer had arrived when the zip was written. */
    inFlight: string[]
    /** URLs of the other rows stored with status 0 or below (HAR's -1), Resource Timing rows aside: requests that failed in transport. */
    failedInTransport: string[]
    /** URLs of the rows answered with status 400 or above. */
    failedByStatus: string[]
  }
  mutations: { count: number; documentAnchors: number }
  /** Screencast frames in timeline order, by the resource stem each reduced image carries as its marker. */
  frames: string[]
  sourceFiles: string[]
  transcript: boolean
  /** `data:image` URIs inlined in the `.trace` streams, which the format before #508 wrote into every frame-snapshot. */
  inlineScreenshots: number
  /** The entries holding frame-snapshot screenshots stored as resources (#508), in stream order. */
  snapshotScreenshots: string[]
  /** Stored stylesheets and fonts listed in `page-resources.ndjson` (#533) whose bytes the zip holds. */
  pageResources: { url: string; kind: string; mimeType: string; size: number }[]
  /** `trace.order` (`recordOrder`): its events' kinds in line order, and how many `before` events carry a `pageSeq`. Absent before it existed. */
  order?: { kinds: string[]; placedActions: number }
}
