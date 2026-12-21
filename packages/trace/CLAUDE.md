# trace — design notes and known debt

Owns the pure transforms that turn captured events into trace-zip content, and the zip reader (`packages/trace/src`).

## Known debt

- **Actions that only read the page inherit the preceding action's capture.** Where: `packages/trace/src/trace-frame-snapshots.ts` `claimAfter`. It is non-consuming and falls back to the latest earlier capture, because several actions share one page state. Nightwatch's batched assertion rows collapse onto one instant, and handing the capture to the first claimant left the rest with no DOM. Nightwatch takes no capture for an assertion row (`captureAssertCommand`): those rows sit on their real execution window, so probing there records a page seconds stale.
- **Another tool's page tree reads markup alone.** Where: `packages/trace/src/dom-snapshot-text.ts`, `dom-roles.ts`. With no layout or computed style, an element hidden by a stylesheet stays in the tree, every node counts as in the viewport, an iframe's document is left out (its snapshots are resolved per frame but not inlined), and checked state and input values are not shown, as our own snapshot text shows no state either. A page past 50,000 nodes or 5,000 tree lines is cut, with a closing line saying so; once a trace's captures have resolved 1,000,000 nodes, each further page shows that line alone (`trace-reader-foreign-snapshots.ts`), and a capture repeating an unchanged page reuses its text.
