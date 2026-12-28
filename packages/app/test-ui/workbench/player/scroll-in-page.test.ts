// The replay brings what an action touched into view, inside the replayed page alone.

import { centreInPage } from '@components/browser/scroll-in-page.js'

const PAGE = `<!doctype html><body style="margin:0;height:3000px">
  <div id="list" style="margin-top:1400px;height:200px;overflow:auto">
    <p id="row" style="margin:900px 0;height:20px">here</p>
  </div>
</body>`

describe('centring what an action touched', () => {
  // Regression: on a small window the panels were scrolled over the page.
  it('scrolls the page and the lists in it, and nothing around its frame', async () => {
    const around = document.createElement('div')
    around.style.cssText = 'height:200px;overflow:auto'
    const frame = document.createElement('iframe')
    frame.style.cssText = 'display:block;margin-top:300px;height:400px;border:0'
    frame.srcdoc = PAGE
    const loaded = new Promise((resolve) => (frame.onload = resolve))
    around.append(frame)
    document.body.append(around)
    await loaded

    const page = frame.contentDocument!
    const row = page.getElementById('row')!
    centreInPage(row)

    expect(around.scrollTop).toBe(0)
    expect(page.getElementById('list')!.scrollTop).toBeGreaterThan(500)
    const { top, bottom } = row.getBoundingClientRect()
    expect(Math.abs((top + bottom) / 2 - 200)).toBeLessThan(2)
    around.remove()
  })
})
