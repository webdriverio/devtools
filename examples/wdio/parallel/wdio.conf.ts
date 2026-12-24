// Three spec files in three browsers at once, on one dashboard: `pnpm demo:wdio:parallel`.
import { config as mocha } from '../mocha/wdio.conf.js'

export const config: WebdriverIO.Config = {
  ...mocha,
  specs: ['./*.e2e.ts'],
  maxInstances: 3
}
