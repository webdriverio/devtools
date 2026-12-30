---
paths:
  - "packages/selenium-devtools-py/pyproject.toml"
  - "packages/selenium-devtools-py/changes/**"
  - "packages/selenium-devtools-py/src/**"
  - ".changeset/**"
  - ".github/workflows/release.yml"
  - ".github/workflows/python.yml"
  - ".github/workflows/python-release.yml"
  - "packages/selenium-devtools-py/scripts/changes.py"
---

# Releasing

Scope: npm changesets, Selenium for Python release fragments, and the release workflows.

## Rules

- A published npm package change gets a changeset: `pnpm exec changeset`, committed as `.changeset/*.md`. Why: changesets finds packages through the pnpm workspace, and Selenium for Python is not in it.
- A Selenium for Python change gets a fragment in `packages/selenium-devtools-py/changes/` whose frontmatter carries only the bump level (`patch`, `minor` or `major`). Why: a changeset naming `selenium-devtools-py` fails `changeset version` and takes the npm release down with it.
- Never hand-edit the npm or Python version. Why: the release assembles the version and changelog from changesets and fragments.
- A direct `CHANGELOG.md` edit satisfies `python.yml` only before the first release (a `py-v*` tag exists after one, `packages/selenium-devtools-py/scripts/changes.py`). Why: after it, a direct edit documents without bumping, so the release finds no fragment and republishes an existing version.
- Publish npm before Python; the order is manual, since `python-release.yml` is `workflow_dispatch` with no `needs:` link to `release.yml`. Why: `BACKEND_NPM_VERSION` (`packages/selenium-devtools-py/src/selenium_devtools/constants.py`) names the backend a `pip install` user runs.
- Name every backend feature Selenium for Python depends on in `scripts/check_backend_pin.py` `REQUIRED_BACKEND_NAMES`, by a contract literal the backend bundle carries only when it serves the feature, and add the name in the pin-bump PR rather than the feature PR. Why: the release order is manual, so a PyPI release against an older backend ships the feature dead with the run still green; and the check runs on every PR, so the feature PR, whose backend is not published yet, would fail it.
- Pending for the next pin bump: `ACTION_SNAPSHOT_PAGE_SOURCE_KEY` (page-source parsing for native element trees), `BASELINE_RESPONSES_PATH` (the recorded responses a replayed rerun serves), `SCOPE_ORDER_EVENTS` (the page events a `record_order` run sends, kept with a preserved attempt and served back as the `order` a replayed rerun follows), `SCOPE_REPLAY_REPORT` (how far a replayed test followed its recording, which Compare reads), `REPLAY_GUARD_GLOBAL` (the page guard the served collector bundle reads; a backend older than it serves no `requests` list, and the guard then knows the recorded responses' paths only), `LIVE_MCP_PATH` (`/mcp`, the dashboard's MCP tools a backend started with `--mcp` serves; an older backend ignores `--mcp`, and the adapter then probes `LIVE_STATUS_PATH`, finds no route and prints no connect hint).
- Tag `py-v<version>` only after a successful publish. Why: the tag then names the published tree rather than a version nothing has computed yet.

## Accepted residuals

- `release.yml` opens the pin-bump PR with `GITHUB_TOKEN` unless `PIN_BUMP_TOKEN` is set. A PR raised with `GITHUB_TOKEN` gets no checks until it is closed and reopened.
