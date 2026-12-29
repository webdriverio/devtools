/**
 * The dashboard's tools as an AI sees them: names, descriptions and inputs. One
 * list, which both the dashboard's `/mcp` route and the `devtools-mcp` command
 * register, so the two can never offer different tools.
 */

import { z, type ZodRawShape } from 'zod'

export interface DashboardToolDefinition {
  name: string
  description: string
  inputSchema: ZodRawShape
  readOnly: boolean
}

const STATES = ['passed', 'failed', 'skipped', 'pending', 'running'] as const
const LEVELS = ['trace', 'debug', 'log', 'info', 'warn', 'error'] as const
const SOURCES = ['browser', 'test', 'terminal'] as const
const STATUS_KINDS = ['ok', 'redirect', 'error', 'pending', 'unknown'] as const
const ACTION_STATUSES = ['passed', 'failed', 'retried'] as const

/** Characters a result takes unless the AI asks for more: about 2000 tokens. */
export const DEFAULT_TOOL_MAX_CHARS = 8000

const maxChars = z
  .number()
  .int()
  .min(1000)
  .optional()
  .describe(`Result size cap; default ${DEFAULT_TOOL_MAX_CHARS}`)
const cursor = z.string().optional().describe('nextCursor of the previous page')
const trace = z.string().describe('Trace id from live_open')
const around = {
  action: z.string().optional().describe('callId to center on'),
  windowMs: z.number().int().min(0).optional().describe('ms each side')
}

export const DASHBOARD_TOOLS: readonly DashboardToolDefinition[] = [
  {
    name: 'live_status',
    description:
      'The run on the DevTools dashboard: each test so far with its state (failed first), error and parent suite, the counts, and whether a test process is still connected. Start here.',
    inputSchema: {
      state: z.enum(STATES).optional().describe('Only tests in this state'),
      cursor,
      maxChars
    },
    readOnly: true
  },
  {
    name: 'live_open',
    description:
      'Open the run, one finished test (uid from live_status; its `parent` opens the whole suite, or the Cucumber scenario of a step), or its preserved run (uid + baseline) as a trace: returns a trace id for the trace_* tools, a summary and, when it failed, its first failed action in full, as trace_action gives it. Built when asked; open again to see what happened since. A test still running reads as passed until a row fails, so take states from live_status. When tests ran at the same time, open one of them: in the whole run they share one timeline, which cuts their durations short.',
    inputSchema: {
      uid: z.string().optional(),
      baseline: z.boolean().optional().describe('With uid: its preserved run'),
      maxChars
    },
    readOnly: true
  },
  {
    name: 'trace_errors',
    description:
      'Every error in a trace: failed actions and steps first, then console errors and failed requests (repeats counted), each with the callId, or requestId for trace_network_request, to inspect.',
    inputSchema: { trace, cursor, maxChars },
    readOnly: true
  },
  {
    name: 'trace_actions',
    description:
      "A trace's actions in order, a page at a time; filter by status, a test or step callId, or time.",
    inputSchema: {
      trace,
      status: z.enum(ACTION_STATUSES).optional(),
      group: z.string().optional().describe('Test or step callId'),
      fromMs: z.number().min(0).optional(),
      toMs: z.number().min(0).optional(),
      cursor,
      maxChars
    },
    readOnly: true
  },
  {
    name: 'trace_action',
    description:
      'One action in full: arguments, result, error with expected and actual, the test source around its call site and, when it failed, causes: what the run recorded that explains it, strongest first.',
    inputSchema: {
      trace,
      callId: z.string(),
      contextLines: z.number().int().min(0).max(20).optional(),
      maxChars
    },
    readOnly: true
  },
  {
    name: 'trace_console',
    description:
      'Console and test output, errors only unless levels says otherwise ([] for all); filter by text, source, or around an action.',
    inputSchema: {
      trace,
      levels: z.array(z.enum(LEVELS)).optional(),
      sources: z.array(z.enum(SOURCES)).optional(),
      text: z.string().optional(),
      ...around,
      cursor,
      maxChars
    },
    readOnly: true
  },
  {
    name: 'trace_network',
    description:
      'Requests in time order with status and timing, no headers or bodies; filter by status kind, URL, or around an action.',
    inputSchema: {
      trace,
      status: z.array(z.enum(STATUS_KINDS)).optional(),
      url: z.string().optional(),
      ...around,
      cursor,
      maxChars
    },
    readOnly: true
  },
  {
    name: 'trace_network_request',
    description:
      'One request by the id trace_network listed: headers, timings, and its response body when body is set.',
    inputSchema: {
      trace,
      id: z.string(),
      body: z.boolean().optional(),
      maxChars
    },
    readOnly: true
  },
  {
    name: 'trace_snapshot',
    description:
      'The page as an accessibility tree with locators at an action, as it was then; scope it to a locator or text. For a live run it is rebuilt from the recorded page: for one test its failed rows and the ones nearest its end, on a large page not all; only the failed rows when the whole run was opened; `capture` says which action the page was read at, and an element a stylesheet hides is listed too.',
    inputSchema: {
      trace,
      callId: z.string(),
      locator: z.string().optional(),
      text: z.string().optional(),
      cursor,
      maxChars
    },
    readOnly: true
  },
  {
    name: 'trace_test_selector',
    description:
      "Which elements a selector finds on the page an action left behind (tag, text, a locator of its own where one is known; `total` counts them), so a locator fix can be checked without a rerun. Takes CSS, XPath and WebdriverIO's text forms. For an action that opened another page, name the action before it. The recorded page has no layout, so a match does not say the element was visible or clickable, and it holds nothing inside an iframe.",
    inputSchema: {
      trace,
      callId: z.string(),
      selector: z.string(),
      cursor,
      maxChars
    },
    readOnly: true
  },
  {
    name: 'trace_screenshot',
    description: 'The screenshot at an action, as an image.',
    inputSchema: { trace, callId: z.string() },
    readOnly: true
  },
  {
    name: 'trace_timeline',
    description:
      'Actions, console lines and requests merged in time order, in a window (fromMs/toMs) or around an action.',
    inputSchema: {
      trace,
      fromMs: z.number().min(0).optional(),
      toMs: z.number().min(0).optional(),
      ...around,
      cursor,
      maxChars
    },
    readOnly: true
  },
  {
    name: 'trace_source',
    description:
      'Test source the trace captured, around an action (callId) or a file and line.',
    inputSchema: {
      trace,
      callId: z.string().optional(),
      file: z.string().optional(),
      line: z.number().int().min(1).optional(),
      contextLines: z.number().int().min(0).max(50).optional(),
      maxChars
    },
    readOnly: true
  },
  {
    name: 'live_compare',
    description:
      "A preserved test against its latest run, as the dashboard's Compare tab shows it: where they first part, each side's action and error there, the console and requests around it.",
    inputSchema: { uid: z.string(), maxChars },
    readOnly: true
  },
  {
    name: 'live_rerun',
    description:
      "Rerun a test (in a Cucumber run, a scenario: a step's parent) as the dashboard's Rerun does; testUid '*' runs every test, as the dashboard's Run All does. preserve: Preserve & Rerun, keeping the current run to compare with live_compare; replayNetwork (with preserve): serve the rerun the recorded responses, to tell a flaky server from a flaky test. Runs the test command on this machine.",
    inputSchema: {
      testUid: z.string(),
      preserve: z.boolean().optional(),
      replayNetwork: z.boolean().optional()
    },
    readOnly: false
  },
  {
    name: 'live_stop',
    description:
      "Stop a rerun the dashboard or live_rerun started, as the dashboard's Stop does.",
    inputSchema: {},
    readOnly: false
  }
]
