// The keyboard in a list of rows: one tab stop, arrows between its rows.

import { browser } from '@wdio/globals'
import { html, LitElement } from 'lit'

import { RowFocus } from '@components/row-focus.js'

import { mount, settle } from '../support/mount.js'

class RowHost extends LitElement {
  open = false
  rows = new RowFocus(this, () => '#rows')

  render() {
    return html`<button id="before">before</button>
      <div id="rows">
        <div><button data-row tabindex="-1" id="first">first</button></div>
        <div style="display:none">
          <button data-row tabindex="-1" id="hidden">hidden</button>
        </div>
        <div>
          <button
            aria-expanded=${this.open}
            tabindex="-1"
            @click=${() => {
              this.open = !this.open
              this.requestUpdate()
            }}
          >
            toggle
          </button>
          <button data-row tabindex="-1" id="second">second</button>
        </div>
      </div>
      <button id="after">after</button>`
  }
}
customElements.define('row-focus-host', RowHost)

describe('keyboard movement in a list of rows', () => {
  let host: RowHost
  const focused = () => host.shadowRoot?.activeElement?.id
  const press = (key: string | string[]) => browser.keys(key)

  beforeEach(async () => {
    host = await mount<RowHost>('row-focus-host')
    host.shadowRoot!.querySelector<HTMLElement>('#before')!.focus()
  })

  it('is one stop for Tab, which comes back to the row last visited', async () => {
    await press('Tab')
    expect(focused()).toBe('first')
    await press('ArrowDown')
    expect(focused()).toBe('second')
    await press('Tab')
    expect(focused()).toBe('after')
    await press(['Shift', 'Tab'])
    expect(focused()).toBe('second')
  })

  it('steps over rows that are not shown and stops at the ends', async () => {
    await press('Tab')
    await press('ArrowUp')
    expect(focused()).toBe('first')
    await press('ArrowDown')
    await press('ArrowDown')
    expect(focused()).toBe('second')
  })

  it('opens a row with Right and closes it with Left', async () => {
    await press('Tab')
    await press('ArrowDown')
    await press('ArrowRight')
    await settle(host)
    expect(host.open).toBe(true)
    await press('ArrowRight')
    expect(host.open).toBe(true)
    await press('ArrowLeft')
    expect(host.open).toBe(false)
  })
})
