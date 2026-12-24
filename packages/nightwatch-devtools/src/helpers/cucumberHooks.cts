/**
 * Cucumber support file — injected into @cucumber/cucumber's `require` list by
 * the DevTools plugin at runtime.  Because Cucumber loads this file itself
 * (via its own require machinery), we are guaranteed to be using the SAME
 * supportCodeLibraryBuilder singleton that the user's step definitions use.
 *
 * Hook ordering (@cucumber/cucumber ignores any `order` option):
 *   Before → FIFO (registration order), so ours runs AFTER Nightwatch's
 *            browser-launch hook in `_setup_cucumber_runner.js`.
 *   After  → LIFO (reverse registration order), so registering a single After
 *            hook here runs BEFORE Nightwatch's browser-quit hook, while
 *            `this.browser` is still live. Capture runs first, then finalize
 *            stamps the outcome and flushes the slice and per-test artifacts.
 *
 * NOTE: This is intentionally a .cts file so TypeScript compiles it as CJS
 * (required by Cucumber's loader when the surrounding package is ESM).
 */

interface CucumberApi {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  Before(fn: (this: any, arg: any) => Promise<void>): void
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  After(fn: (this: any, arg: any) => Promise<void>): void
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  BeforeStep(fn: (this: any, arg: any) => Promise<void>): void
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  AfterStep(fn: (this: any, arg: any) => Promise<void>): void
}

// @cucumber/cucumber is NOT a direct dependency of this package.
// At runtime this require() is resolved from the user's project (via Cucumber's
// own loader), so it always gets the same singleton the step definitions use.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { Before, After, BeforeStep, AfterStep } = require('@cucumber/cucumber') as CucumberApi

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { PLUGIN_GLOBAL_KEY } = require('../plugin-global-key.js') as { PLUGIN_GLOBAL_KEY: string }

// The plugin instance is stored here by NightwatchDevToolsPlugin.before()
interface CucumberPluginBridge {
  cucumberBefore(browser: unknown, pickle: unknown): Promise<void>
  cucumberBeforeQuit(browser: unknown): Promise<void>
  cucumberAfter(browser: unknown, result: unknown, pickle: unknown): Promise<void>
  cucumberBeforeStep(browser: unknown, pickleStep: unknown, pickle: unknown): Promise<void>
  cucumberAfterStep(browser: unknown, result: unknown, pickleStep: unknown, pickle: unknown): Promise<void>
}

Before(async function (this: any, { pickle }: any) {
  const plugin = (globalThis as Record<string, unknown>)[PLUGIN_GLOBAL_KEY] as CucumberPluginBridge | undefined
  if (this.browser && plugin) {
    await plugin.cucumberBefore(this.browser, pickle)
  }
})

// Single After hook so LIFO ordering runs capture then finalize sequentially
// before Nightwatch's earlier-registered After quits the browser.
After(async function (this: any, { result, pickle }: any) {
  const plugin = (globalThis as Record<string, unknown>)[PLUGIN_GLOBAL_KEY] as CucumberPluginBridge | undefined
  if (this.browser && plugin) {
    await plugin.cucumberBeforeQuit(this.browser)
    await plugin.cucumberAfter(this.browser, result, pickle)
  }
})

BeforeStep(async function (this: any, { pickleStep, pickle }: any) {
  const plugin = (globalThis as Record<string, unknown>)[PLUGIN_GLOBAL_KEY] as CucumberPluginBridge | undefined
  if (this.browser && plugin) {
    await plugin.cucumberBeforeStep(this.browser, pickleStep, pickle)
  }
})

AfterStep(async function (this: any, { result, pickleStep, pickle }: any) {
  const plugin = (globalThis as Record<string, unknown>)[PLUGIN_GLOBAL_KEY] as CucumberPluginBridge | undefined
  if (this.browser && plugin) {
    await plugin.cucumberAfterStep(this.browser, result, pickleStep, pickle)
  }
})
