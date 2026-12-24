import { Builder } from 'selenium-webdriver'
import { Options } from 'selenium-webdriver/chrome.js'
import { DevTools } from '@wdio/selenium-devtools'

export const BASE_URL = (
  process.env.DEVTOOLS_EXAMPLE_BASE_URL || 'https://the-internet.herokuapp.com'
).replace(/\/+$/, '')

DevTools.configure({
  mode: process.env.DEVTOOLS_MODE || 'live',
  headless: true
})

// Chrome's password-leak check stops all input to a tab after the demo password is submitted; see examples/CLAUDE.md.
const options = new Options().addArguments(
  '--host-resolver-rules=MAP passwordsleakcheck-pa.googleapis.com 127.0.0.1'
)

export const openBrowser = () =>
  new Builder().forBrowser('chrome').setChromeOptions(options).build()
