/**
 * Measures the test process's memory over a long Selenium run with the adapter
 * in trace mode, for before and after comparisons of a capture change.
 *
 * MEM_TESTS tests (default 1) share MEM_MINUTES (default 10), repeating twelve
 * page-changing actions per loop on the-internet.herokuapp.com. Every 10 s the
 * process forces a garbage collection and records `process.memoryUsage()` as a
 * CSV row; the process's peak memory is appended when it exits, since the
 * session trace is written after the last sample.
 *
 *   MEM_LABEL=after MEM_TESTS=40 MEM_GRANULARITY=test \
 *     pnpm --filter @wdio/selenium-devtools measure:memory
 *
 * Options, all environment variables:
 *   MEM_LABEL            names the CSV (default `trace`, or `baseline` with MEM_ADAPTER=off)
 *   MEM_GRANULARITY      the adapter's traceGranularity (default `session`)
 *   MEM_FILMSTRIP=off    turns the dense filmstrip off
 *   MEM_ADAPTER=off      runs the same tests without the adapter, as the baseline
 *   MEM_ADAPTER_HEADLESS=on  also sets the adapter's own headless option
 *   MEM_DRIVER_LOG=on    writes ChromeDriver's verbose log beside the CSV (hundreds of MB)
 *   MEM_OUT              the CSV path (default `results/selenium-memory-<label>.csv` here)
 *
 * The adapter and selenium-webdriver resolve from this file's checkout, so run
 * it from the checkout being measured: one checkout's runner with another's
 * spec measures the wrong adapter. Don't add mocha's `--exit`: the adapter
 * writes a session trace after the run ends, and `--exit` ends the process
 * before that write finishes.
 */

import { strict as assert } from 'node:assert'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Builder, By } from 'selenium-webdriver'

const adapterOn = process.env.MEM_ADAPTER !== 'off'
const label = process.env.MEM_LABEL || (adapterOn ? 'trace' : 'baseline')
const minutes = Number(process.env.MEM_MINUTES || 10)
const tests = Math.max(1, Number(process.env.MEM_TESTS || 1))
const out =
  process.env.MEM_OUT ||
  path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    'results',
    `selenium-memory-${label}.csv`
  )

if (adapterOn) {
  const { DevTools } = await import('@wdio/selenium-devtools')
  DevTools.configure({
    mode: 'trace',
    traceGranularity: process.env.MEM_GRANULARITY || 'session',
    filmstrip: process.env.MEM_FILMSTRIP !== 'off',
    // The spec starts Chrome headless itself; the adapter's option adds a second, older headless flag.
    headless: process.env.MEM_ADAPTER_HEADLESS === 'on'
  })
}

const BASE = 'https://the-internet.herokuapp.com'
const mb = (bytes) => (bytes / 1024 / 1024).toFixed(1)

// The session trace is written after the last sample, so its peak shows only in the process's maximum.
process.on('exit', () => {
  // A run that failed before its first sample has no CSV to add to.
  if (fs.existsSync(out)) {
    const peak = (process.resourceUsage().maxRSS / 1024).toFixed(1)
    fs.appendFileSync(out, `# peak_rss_mb,${peak}\n`)
  }
})

function sample(startedAt, actions) {
  globalThis.gc?.()
  const m = process.memoryUsage()
  const row = [
    Math.round((Date.now() - startedAt) / 1000),
    actions,
    mb(m.rss),
    mb(m.heapUsed),
    mb(m.external),
    mb(m.arrayBuffers)
  ].join(',')
  fs.appendFileSync(out, `${row}\n`)
  return row
}

describe(`memory over ${minutes} minutes in ${tests} test(s) (${label})`, function () {
  this.timeout(0)
  let driver
  let startedAt
  let actions = 0
  let nextSample

  before(async () => {
    fs.mkdirSync(path.dirname(out), { recursive: true })
    fs.writeFileSync(
      out,
      'seconds,actions,rss_mb,heap_used_mb,external_mb,array_buffers_mb\n'
    )
    const chrome = await import('selenium-webdriver/chrome.js')
    const options = new chrome.Options()
    options.addArguments('--headless=new')
    options.addArguments('--window-size=1280,800')
    const builder = new Builder().forBrowser('chrome').setChromeOptions(options)
    if (process.env.MEM_DRIVER_LOG === 'on') {
      // ChromeDriver's own log, to see why its connection drops.
      builder.setChromeService(
        new chrome.ServiceBuilder()
          .loggingTo(out.replace(/\.csv$/, '-chromedriver.log'))
          .enableVerboseLogging()
      )
    }
    driver = await builder.build()
  })

  after(async () => {
    console.log(sample(startedAt, actions))
    await driver?.quit()
    console.log(`memory samples written to ${out}`)
  })

  for (let n = 1; n <= tests; n++) {
    it(`repeats page-changing actions, part ${n} of ${tests}`, async () => {
      startedAt ??= Date.now()
      nextSample ??= startedAt
      const endAt = startedAt + (minutes * 60_000 * n) / tests
      while (Date.now() < endAt) {
        await driver.get(`${BASE}/checkboxes`)
        for (const box of await driver.findElements(
          By.css('#checkboxes input')
        )) {
          await box.click()
        }
        await driver.get(`${BASE}/dropdown`)
        await driver.findElement(By.css('#dropdown option[value="2"]')).click()
        await driver.get(`${BASE}/add_remove_elements/`)
        const add = await driver.findElement(
          By.css('button[onclick="addElement()"]')
        )
        for (let i = 0; i < 3; i++) {
          await add.click()
        }
        await driver.findElement(By.css('#elements button')).click()
        assert.equal(
          (await driver.findElements(By.css('#elements button'))).length,
          2
        )
        await driver.get(`${BASE}/inputs`)
        await driver.findElement(By.css('input[type="number"]')).sendKeys('42')
        actions += 12
        if (Date.now() >= nextSample) {
          console.log(sample(startedAt, actions))
          nextSample += 10_000
        }
      }
    })
  }
})
