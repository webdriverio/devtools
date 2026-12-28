// The HAR mapping lives in shared, which the app's HAR download reads too.
export {
  networkRequestToHar,
  type HarResponseContent,
  type HarTimings,
  type ResourceSnapshotEntry
} from '@wdio/devtools-shared'
