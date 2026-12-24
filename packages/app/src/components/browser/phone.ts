// The phone a capture was taken on: its body, and around a web page the status
// bar and the browser's address that the captured viewport leaves out.

import type { DeviceInfo, ImageSize } from '@wdio/devtools-shared'
import { css, html, nothing, type TemplateResult } from 'lit'

import { isTablet, type PhoneBars } from './phone-screen.js'
import '~icons/mdi/lock.js'

/** A phone with what was captured on it. */
export interface Phone {
  device: DeviceInfo
  /** Its screen, in the captured page's pixels or the picture's. */
  size: ImageSize
  /** With a page on it that leaves room for them. */
  bars?: PhoneBars
  page?: ImageSize
}

/** The host is all a phone's browser shows of an address. */
function hostOf(url: string): string {
  try {
    return new URL(url).host || url
  } catch {
    return url
  }
}

const address = (url: string | undefined) => html`
  <div class="address" title="${url ?? nothing}">
    ${
      url?.startsWith('https')
        ? html`<icon-mdi-lock aria-hidden="true"></icon-mdi-lock>`
        : nothing
    }
    <span class="truncate">${url ? hostOf(url) : nothing}</span>
  </div>
`

const bar = (
  edge: 'top' | 'bottom',
  bars: PhoneBars,
  url: string | undefined
) => html`
  <div
    class="phone-bar ${edge}"
    style="height: calc(var(--screen) * ${bars[edge]})"
  >
    ${
      edge === 'top' && bars.camera
        ? html`<i class="camera ${bars.camera}"></i>`
        : nothing
    }
    ${bars.address === edge ? address(url) : nothing}
    ${edge === 'bottom' ? html`<i class="home"></i>` : nothing}
  </div>
`

/** `page` as it stands on the screen; the same element with and without a phone, so its frame is never loaded again. */
export const renderScreen = (
  page: TemplateResult,
  phone: Phone | undefined,
  url: string | undefined
) => {
  const bars = phone?.bars
  const body = phone
    ? `phone ${phone.device.platform} ${isTablet(phone.size) ? 'tablet' : ''}`
    : ''
  return html`
    <div class="screen ${body}">
      ${bars ? bar('top', bars, url) : nothing} ${page}
      ${bars ? bar('bottom', bars, url) : nothing}
    </div>
  `
}

export const phoneStyles = css`
  .screen {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  section.on-phone {
    align-items: center;
    gap: 6px;
    overflow: visible;
    border-radius: 0;
    background: none;
    box-shadow: none;
  }
  .on-phone header {
    width: 100%;
    box-sizing: border-box;
    border: 0;
  }

  /* The body is its border, so the screen's corners follow it. */
  .phone {
    --page: #fff;
    --ink: oklch(from var(--page) clamp(0, (0.62 - l) * 1000, 1) 0 0);
    box-sizing: border-box;
    max-width: 100%;
    overflow: hidden;
    border: 7px solid #18181b;
    border-radius: calc(var(--screen, 300px) * 0.16 + 7px);
    background: var(--page);
    box-shadow:
      0 0 0 1.5px #56565e,
      0 22px 50px -16px rgb(0 0 0 / 0.55);
  }
  .phone.android {
    border-radius: calc(var(--screen, 300px) * 0.09 + 7px);
  }
  .phone.tablet {
    border-radius: calc(var(--screen, 300px) * 0.03 + 7px);
  }

  .phone-bar {
    position: relative;
    flex: none;
    color: var(--ink);
  }
  .phone-bar > * {
    position: absolute;
    left: 50%;
    translate: -50% 0;
  }
  .camera {
    top: calc(var(--screen) * 0.028);
    border-radius: 99px;
    background: #000;
  }
  .camera.island {
    width: calc(var(--screen) * 0.31);
    height: calc(var(--screen) * 0.092);
  }
  .camera.dot {
    width: calc(var(--screen) * 0.055);
    height: calc(var(--screen) * 0.055);
  }
  .home {
    bottom: calc(var(--screen) * 0.02);
    width: 34%;
    height: max(2px, calc(var(--screen) * 0.011));
    border-radius: 99px;
    background: currentColor;
    opacity: 0.8;
  }
  .phone-bar .address {
    box-sizing: border-box;
    width: 84%;
    height: calc(var(--screen) * 0.105);
    padding: 0 6%;
    border-radius: 99px;
    font-size: max(9px, calc(var(--screen) * 0.039));
    color: inherit;
    background: color-mix(in oklab, var(--page), var(--ink) 9%);
  }
  .tablet .home {
    bottom: calc(var(--screen) * 0.008);
    height: max(2px, calc(var(--screen) * 0.005));
  }
  .phone-bar .address > icon-mdi-lock {
    width: 1em;
    height: 1em;
  }
  .tablet .phone-bar .address {
    width: 60%;
    height: calc(var(--screen) * 0.045);
    font-size: max(9px, calc(var(--screen) * 0.018));
  }
  .phone-bar.top .address {
    bottom: calc(var(--screen) * 0.018);
  }
  .phone-bar.bottom .address {
    top: calc(var(--screen) * 0.035);
  }
`
