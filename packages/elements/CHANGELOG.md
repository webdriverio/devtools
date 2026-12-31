# @wdio/elements

## 1.3.2

### Patch Changes

- 917491a: The page's accessibility tree no longer gives an input whose `type` is named like a built-in object property, such as `__proto__`, a role it does not have: it is a textbox, as any other unknown type is. The tree used to show it as `[object Object]`.

## 1.3.1

### Patch Changes

- 4f7e9f3: The published type declarations are now self-contained. They imported `BrowserElementInfo`, `AccessibilityNode`, `ElementWithLocators` and the other element and locator types from an internal package that is not published, so with `skipLibCheck` off a consumer got `TS2307: Cannot find module '@wdio/devtools-core/...'`, and with it on every one of those types, and the results of `getElements` and `getInteractableBrowserElements`, silently became `any`. Those types are now declared in the package itself.
- 8f55484: Native per-action snapshots generate element locators once instead of twice: the element list reuses the locators already built for the visible elements. In a local benchmark on an 846 KB page source, a capture's locator work dropped from 3.2 s to 0.8 s. A name containing `&`, `<` or `"` is now recognised as unique again, so such an element keeps its accessibility-id locator instead of falling back to XPath. The element tree `@wdio/elements` returns now carries those locators, so a snapshot serialized from it reuses them, and two same-type elements with identical bounds no longer share one `.instance()` index. `minAttributeCount` no longer counts the internal `_`-prefixed attributes the tree carries.

## 1.3.0

### Minor Changes

- 9b17206: `getSnapshot` can now render with `@wdio/snapshot`, the renderer behind `wdio session snapshot --selectors`. It is used on WebdriverIO 10.2 (prereleases included) with `@wdio/snapshot` 10.x from 10.2 resolvable (`npm i -D @wdio/snapshot`, declared as an optional peer `^10.2.0`); otherwise, including on WebdriverIO 9 and 10.0–10.1, the current output is kept. The result gains `format: 'legacy' | 'snapshot'`, and on the snapshot path `refs`; `elements` is filled on both paths. `inViewportOnly` defaults to viewport-only on both renderers. `browser.getSnapshot()` in the service defaults to the viewport on both. Existing code keeps compiling. With npm, `@wdio/cli` 10.2 already brings `@wdio/snapshot` (through `@wdio/session`), so a WebdriverIO 10.2 project that installed the CLI renders with `@wdio/snapshot` unless it removes it; without the CLI, install it yourself. `browser.getSnapshot()` and the service's options are now typed for consumers of `@wdio/devtools-service`: the `WebdriverIO` augmentation was declared module-local and never applied.

### Patch Changes

- 5ef8f48: Password fields are now masked in the replayed page by default, in live and trace mode alike. The collector replaces the value of every `<input type="password">` with `••••`, a fixed placeholder that hides its length, before it leaves the browser: the DOM anchor, the per-keystroke field-state records and `value` attribute mutations all carry the placeholder, and a field a show-password toggle turned into a text input stays masked. Other fields are recorded as typed, and command rows (the Actions list, the trace's action titles, `transcript.md`) keep the real typed text, password included.

  Two options control it: `maskSelectors: ['.account-number']` also masks the text, value and text-bearing attributes (`aria-label`, `title`, `alt`, `placeholder`) of every element a CSS selector matches in the replayed page (the A11y tab and the element list then name it `••••` and never locate it by its text), and `maskInputs: false` turns the password masking off. Masking only changes the replayed page: the typed password is still in its command row, and screenshots, console lines and request bodies are not masked; see the README's "Password masking" section.

- 7aa154b: The accessibility-tree and interactable-element scripts now share one copy of the accessible-name steps they had in common. Names, locators and every export are unchanged.

## 1.2.1

### Patch Changes

- f6a9548: Trace mode no longer slows iOS native tests down the way it did. Each action's snapshot builds element locators from the app's page source, and every uniqueness check scanned the whole document, so the cost grew with the square of the screen's size: 23.5 s for one snapshot of a 750 KB iOS page source. The page source is now indexed once per snapshot, which brings the same snapshot to under 0.3 s with identical locators. Android, whose page sources are smaller and flatter, gains too but was far less affected.

## 1.2.0

### Minor Changes

- 9ef8a33: Accept WebdriverIO 10 as a peer. The service required `webdriverio` `^9.19.1` and `@wdio/protocols` at exactly `9.30.1`, and `@wdio/elements` required `webdriverio` `^9.0.0`, so adding either to a v10 project conflicted with the project's own `webdriverio` and `@wdio/protocols`. Both majors are now accepted. The service uses none of the APIs v10 removed: its `addCommand` call already passes no third argument, and assertion folding keys on the matcher's value-read command, not on the matcher name that v10 now reports as the alias.

## 1.1.2

### Patch Changes

- aeb3804: A trace records the same thing whichever runner produced it, and the player reads it back in that runner's own terms.

  **Locators you can paste into your own test.** The accessibility tree and element overlay used to hand back `a*=Logout` to everyone — WebdriverIO syntax, which Selenium's `By.css` and Nightwatch's `'css selector'` both reject. Each trace now carries its runner, and a captured locator is written in that runner's dialect: WebdriverIO keeps its text form, Selenium gets XPath, and Nightwatch prefers a native CSS locator (`button[type="submit"]`) because it is the one runner that reads a bare selector string under a default strategy. Where an XPath locator is genuinely the best available, the A11y panel names the call that resolves it. The player also resolves XPath now, so those rows draw their overlay boxes, and traces recorded before this still resolve their old locators.

  **Rows name the element they acted on.** Selenium consumes a locator at `findElement` and hands back an opaque handle, so its element rows reached the player with nothing to box or mark — no click points at all. Both Selenium and Nightwatch now carry the element's locator onto the row, including for assertions, which name no element of their own: a `node:assert` resolves its target from the value it was given, and a Nightwatch native assert reads it from the call. A page-level read records that its value belongs to no element, so a title assertion cannot inherit the box of an element that happens to read the same text. WebdriverIO stamps the element a command actually acted on rather than the last one resolved, which was wrong whenever two handles were resolved before either was used.

  **Every document instruments itself.** Selenium now registers its page collector at document start over BiDi, as the WebdriverIO and Nightwatch adapters already did, instead of appending a script after each navigation. On a fast two-page form that recovers input events that were being dropped while the collector came up, and anchors destination pages that previously lived and died unrecorded. Nightwatch re-establishes the same instrumentation when it replaces a session mid-run, which also restores network capture that was silently absent for every session after the first.

  **The action tree matches the run.** Nightwatch's `describe/it` interface showed one group for a whole module; each `it` is now its own group. A Cucumber scenario is named instead of showing a generated id, and nests under its feature. A group no longer repeats its parent's name. `traceGranularity: 'session'` covers a whole Nightwatch run rather than only its last browser session, and `'test'` remains the recommendation for Cucumber.

  **Live mode replays the right page.** The player bounded a row's DOM by the next row in arrival order, which is not the next row in time — a Nightwatch native assert, held back until its outcome is known, could bound a row that ran seconds later. Selenium additionally drained the page only at navigation in live mode, leaving nothing to replay between them. Both are fixed; trace-mode replay is unchanged.

  **Fewer swallowed failures.** A screenshot poll landing inside a click could make the click report success while doing nothing; the recorder now stands aside while an input command is in flight. A driver error is no longer mistaken for a probe result, which could put an error object into a screencast frame and lose the run's entire trace at export. A Nightwatch wait that times out produces a row, so the failure appears in the timeline and the Errors tab rather than only in console text, and Cucumber assertions carry a real pass/fail instead of rendering neutral.

## 1.1.1

### Patch Changes

- 64d54a9: - Bump @wdio/devtools-core to 1.0.1

## 1.1.0

### Minor Changes

- e1e859b: ### 🚀 Features

  - **`getSnapshot()`** — single call for web and mobile that returns an AI-readable text tree with embedded `e1`, `e2`, … virtual element IDs plus an elements map for direct selector resolution. No post-processing required.
  - **`browser.getSnapshot()`** — WDIO runtime accessor registered by `@wdio/devtools-service` in the `before` hook, calling `getSnapshot()` directly with zero trace-mode overhead (no screenshot round-trip, no page-settling).

  ### 🛠 Core additions (`@wdio/devtools-core` — private)
  - `buildSnapshot()` — platform-agnostic formatter converting flat `SnapshotNode[]` into text + elements map.
  - `accessibilityNodesToSnapshotNodes()` — web adapter from `AccessibilityNode[]`.
  - `jsonElementToSnapshotNodes()` — mobile adapter from `JSONElement` tree.
  - `isStatictextEchoedByParent()` — shared statictext echo-suppression helper.
  - New types: `SnapshotNode`, `SnapshotElement` (with `qualifiedSelector` for `.instance(N)` disambiguation), `SnapshotResult`.
  - `tagName` field on internal `MobileFlatNode`.
