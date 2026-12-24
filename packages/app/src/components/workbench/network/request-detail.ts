// Shared request-detail block (General + request/response headers + bodies).
// Reused by the live Network panel (DevtoolsNetwork) and the trace-player's
// network drawer (TraceTimeline). The returned markup relies on `networkStyles`
// being present in the host component's shadow root, and on the host importing
// the copy button.

import {
  isTransportFailure,
  requestStatusKind,
  resourceTimingNote,
  type NetworkRequest
} from '@wdio/devtools-shared'
import { html, nothing, type TemplateResult } from 'lit'
import {
  formatBytes,
  formatTime,
  contentType
} from '../../../utils/network-helpers.js'
import {
  FAILED_STATUS_LABEL,
  NO_VALUE,
  REPLAYED_ROW
} from '../../../utils/network-constants.js'

import { asCurl, asFetch, lacksBody } from './copy-request.js'

const ZERO_BYTES = '0B'

/** Bytes a request transferred. A captured 0 (a 204, a HEAD, a body the
 *  collector could not read) is a measured size, where `formatBytes` renders it
 *  as the same dash it gives a size that was never captured at all. */
export function formatTransferSize(size?: number): string {
  return size === 0 ? ZERO_BYTES : formatBytes(size)
}

/** Keyed off `isTransportFailure` rather than status 0 alone, so the card agrees with
 *  the list column for a request that reported an error before any status. */
function statusCode(req: NetworkRequest): string {
  if (req.status) {
    return String(req.status)
  }
  return isTransportFailure(req) ? FAILED_STATUS_LABEL : NO_VALUE
}

function formatBody(body: string): string {
  try {
    return JSON.stringify(JSON.parse(body), null, 2)
  } catch {
    return body
  }
}

function kv(key: string, value: unknown, valueClass = ''): TemplateResult {
  return html`
    <div class="kv">
      <span class="k">${key}</span>
      <span class="v ${valueClass}">${value}</span>
    </div>
  `
}

function headersSection(
  title: string,
  headers: Record<string, string> | undefined
) {
  if (!headers || Object.keys(headers).length === 0) {
    return nothing
  }
  return html`
    <div class="detail-section">
      <div class="detail-title">${title}</div>
      <div class="kv-card">
        ${Object.entries(headers).map(([k, v]) => kv(k, v))}
      </div>
    </div>
  `
}

/** A body, under a skeleton while it is still being read from the trace. */
function bodySection(title: string, body: string | undefined, reading = false) {
  if (!body && !reading) {
    return nothing
  }
  return html`
    <div class="detail-section">
      <div class="detail-title">${title}</div>
      <div class="kv-card relative ${reading ? 'min-h-24' : ''}">
        <div class="kv">
          <span class="v"><pre>${body && formatBody(body)}</pre></span>
        </div>
        <wdio-devtools-placeholder
          over
          ?done="${!reading}"
        ></wdio-devtools-placeholder>
      </div>
    </div>
  `
}

function generalSection(req: NetworkRequest) {
  const kind = requestStatusKind(req)
  const limit = resourceTimingNote(req)
  return html`
    <div class="detail-section">
      <div class="detail-title">General</div>
      <div class="kv-card">
        ${kv('Request URL', req.url)} ${kv('Method', req.method || NO_VALUE)}
        ${kv(
          'Status',
          html`${statusCode(req)} ${req.statusText || ''}`,
          `kind-${kind}`
        )}
        ${kv('Type', contentType(req))}
        ${limit ? kv('Captured from', limit) : nothing}
        ${req.replayed ? kv(REPLAYED_ROW.key, REPLAYED_ROW.value) : nothing}
        ${
          typeof req.time === 'number'
            ? kv('Time', formatTime(req.time))
            : nothing
        }
        ${
          typeof req.size === 'number'
            ? kv('Size', formatTransferSize(req.size))
            : nothing
        }
        ${req.error ? kv('Error', req.error, 'kind-error') : nothing}
      </div>
    </div>
  `
}

/** The request as something to run again outside the test, and its answer as text. */
function copyBar(req: NetworkRequest) {
  return html`<div class="copy-bar">
    <wdio-devtools-copy-button
      label="Copy as cURL"
      .source="${() => asCurl(req)}"
      >cURL</wdio-devtools-copy-button
    >
    <wdio-devtools-copy-button
      label="Copy as fetch"
      .source="${() => asFetch(req)}"
      >fetch</wdio-devtools-copy-button
    >
    ${
      req.responseBody
        ? html`<wdio-devtools-copy-button
            label="Copy the response body"
            .source="${() => formatBody(req.responseBody!)}"
            >Response</wdio-devtools-copy-button
          >`
        : nothing
    }
    ${
      lacksBody(req)
        ? html`<span class="copy-note"
            >The request body was not recorded, so add it before you send
            this.</span
          >`
        : nothing
    }
  </div>`
}

/** Render the full request detail; `readingBody` while its response is still read from the trace. `networkStyles` must be in the host's styles. */
export function renderNetworkRequestDetail(
  req: NetworkRequest,
  readingBody = false
): TemplateResult {
  return html`
    <div class="request-detail">
      ${copyBar(req)} ${generalSection(req)}
      ${headersSection('Request Headers', req.requestHeaders)}
      ${bodySection('Request Body', req.requestBody)}
      ${headersSection('Response Headers', req.responseHeaders)}
      ${bodySection('Response Body', req.responseBody, readingBody)}
    </div>
  `
}
