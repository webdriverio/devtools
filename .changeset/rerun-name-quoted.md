---
'@wdio/devtools-backend': patch
---

Pass a rerun's test name to the runner as one literal piece of its argument, wherever the rerun command template puts `{{testName}}`: bare, inside double quotes or inside single quotes, alone or with other text such as `"^{{testName}}$"` or `"Suite {{testName}}"`. A quote, space, `$`, backtick or backslash in a test title can no longer end the argument, add options to the rerun or undo the regex escaping, and a title that starts with `-` is escaped so the runner cannot read it as an option.
