---
"@wdio/nightwatch-devtools": patch
"@wdio/selenium-devtools": patch
---

List Nightwatch tests whose title is not spelled out in the spec, such as ``it(`signs in as ${name}`)`` or `it('signs in as ' + name)` in a loop, each under its own name with its own steps and outcome. They used to share one row named after the template, which lost the failure, and a test written on the same line as its `describe` lost its steps. Those left out after a failure are listed as skipped, and a test that did not run is never shown as passed. A title with an apostrophe (`"doesn't log in"`) or an escape (`caf\u00e9`) is read whole, and the source link of a test made in a loop opens its line, with Selenium on Mocha and Jest too.
