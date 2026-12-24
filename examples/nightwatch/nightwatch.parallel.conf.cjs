// Three spec files in three browsers at once, on one dashboard: `pnpm demo:nightwatch:parallel`.
const path = require('node:path')

process.env.DEVTOOLS_MODE = process.env.DEVTOOLS_MODE || 'live'
const base = require('./nightwatch.conf.cjs')

const { port: _port, ...webdriver } = base.webdriver

module.exports = {
  ...base,
  src_folders: [path.resolve(__dirname, 'parallel')],
  test_workers: { enabled: true, workers: 3 },
  // Each worker starts its own driver, so none can have a fixed port.
  webdriver
}
