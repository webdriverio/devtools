import { Element } from '@core/element'
import { consume } from '@lit/context'
import { state } from 'lit/decorators.js'

import type {
  CommandLog,
  ConsoleLog,
  Metadata,
  NetworkRequest,
  PreservedAttempt,
  RunPlanWsPayload,
  TraceActionChild,
  TracePlayerFrame
} from '@wdio/devtools-shared'
import {
  actionGroupsContext,
  baselineContext,
  commandContext,
  consoleLogContext,
  framesContext,
  metadataContext,
  networkRequestContext,
  playerArchiveContext,
  runPlanContext,
  selectedTestUidContext,
  suiteContext,
  type PlayerArchive
} from '../../controller/context.js'
import type { SuiteStatsFragment } from '../../controller/types.js'

/** What the Studio reads of the run: the same contexts as the panels. */
export abstract class RunInputs extends Element {
  @consume({ context: commandContext, subscribe: true })
  @state()
  commands?: CommandLog[]

  @consume({ context: suiteContext, subscribe: true })
  @state()
  suites?: Record<string, SuiteStatsFragment>[]

  @consume({ context: runPlanContext, subscribe: true })
  @state()
  plan?: RunPlanWsPayload

  @consume({ context: actionGroupsContext, subscribe: true })
  @state()
  groups?: TraceActionChild[]

  @consume({ context: framesContext, subscribe: true })
  @state()
  frames?: TracePlayerFrame[]

  @consume({ context: playerArchiveContext, subscribe: true })
  @state()
  archive?: PlayerArchive

  @consume({ context: metadataContext, subscribe: true })
  @state()
  metadata?: Metadata

  @consume({ context: consoleLogContext, subscribe: true })
  @state()
  logs?: ConsoleLog[]

  @consume({ context: networkRequestContext, subscribe: true })
  @state()
  requests?: NetworkRequest[]

  @consume({ context: baselineContext, subscribe: true })
  @state()
  baselines?: Map<string, PreservedAttempt>

  @consume({ context: selectedTestUidContext, subscribe: true })
  @state()
  selectedTestUid?: string
}
