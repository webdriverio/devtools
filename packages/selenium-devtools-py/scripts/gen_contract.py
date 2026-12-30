#!/usr/bin/env python3
"""Generate ``_contract.py`` from ``packages/shared`` — the Python side of the
wire contract, derived from the single TS source of truth.

Runs only in the monorepo (dev time); the generated file is committed and ships
inside the wheel, so published installs need neither this script nor `shared`.

It doubles as a drift-guard: if a scope the adapter relies on disappears from
shared's ``TraceLog`` / ``WS_SCOPE``, generation fails loudly rather than
letting the Python side silently send a name the UI no longer understands.

Run:  python3 scripts/gen_contract.py
"""

from __future__ import annotations

import json
import keyword
import re
import sys
from pathlib import Path

# The runner id this adapter reports as. Generated rather than hand-written so
# a rename in shared's TEST_RUNNER_IDS fails generation instead of silently
# shipping a value the app's `isTestRunnerId` narrows away — which degrades to
# the same fallbacks as sending nothing.
REQUIRED_RUNNER_ID = "selenium-webdriver"

# Control scopes the adapter SENDS (as opposed to receives). Generated for the
# same reason the data scopes are: a renamed scope is silent — the frame is
# delivered and dropped, so a command row simply never updates.
REQUIRED_CONTROL_SCOPES = {
    "SCOPE_REPLACE_COMMAND": "replaceCommand",
    "SCOPE_REPLAY_REPORT": "replayReport",
}

# Data scopes the Python adapter emits — each must exist as a TraceLog key.
REQUIRED_DATA_SCOPES = {
    "SCOPE_METADATA": "metadata",
    "SCOPE_COMMANDS": "commands",
    "SCOPE_CONSOLE_LOGS": "consoleLogs",
    "SCOPE_NETWORK_REQUESTS": "networkRequests",
    "SCOPE_SUITES": "suites",
    "SCOPE_SCREENCAST": "screencast",
    "SCOPE_SOURCES": "sources",
    "SCOPE_MUTATIONS": "mutations",
    # The dense filmstrip. The JS adapters hand their recorder's buffer to the
    # exporter in-process; an adapter exporting through the backend sends it.
    "SCOPE_SCREENCAST_FRAMES": "screencastFrames",
    # Per-action element trees — what the trace's A11y tab reads.
    "SCOPE_ACTION_SNAPSHOTS": "actionSnapshots",
    # Stylesheets and fonts the page read back in trace mode, and those reads,
    # whose network rows the backend's trace writer drops.
    "SCOPE_PAGE_RESOURCES": "pageResources",
    "SCOPE_RESOURCE_RE_READS": "resourceReReads",
    # The page events a `record_order` run's collector numbered, kept with a preserved attempt for ordered replay.
    "SCOPE_ORDER_EVENTS": "orderEvents",
}

# Ordered recording and replay: the page globals, the page calls and the settle bound, held equal to shared's.
ORDER_STRING_CONSTANTS = (
    "RECORD_ORDER_GLOBAL",
    "REPLAY_ORDER_GLOBAL",
    "ORDER_MARK_EXPRESSION",
    "ORDER_REPLAY_EXPRESSION",
)

# A replay's page guard (shared/replay-guard.ts): its page global, and the blocked-request note's bounds.
GUARD_STRING_CONSTANTS = ("REPLAY_GUARD_GLOBAL",)
GUARD_NUMBER_CONSTANTS = ("REPLAY_MAX_BLOCKED", "REPLAY_BLOCKED_SHOWN")


def _repo_root() -> Path:
    for parent in Path(__file__).resolve().parents:
        if (parent / "packages" / "shared" / "package.json").exists():
            return parent
    raise SystemExit("could not locate the monorepo root (packages/shared)")


def _shared_version(shared: Path) -> str:
    pkg = json.loads((shared / "package.json").read_text())
    return pkg["version"]


def _trace_log_keys(types_ts: str) -> list[str]:
    m = re.search(r"export interface TraceLog \{(.*?)\n\}", types_ts, re.DOTALL)
    if not m:
        raise SystemExit("could not find `interface TraceLog` in shared/types.ts")
    return re.findall(r"^\s*(\w+)\??:", m.group(1), re.MULTILINE)


def _ws_scopes(routes_ts: str) -> dict[str, str]:
    m = re.search(r"export const WS_SCOPE = \{(.*?)\n\} as const", routes_ts, re.DOTALL)
    if not m:
        raise SystemExit("could not find `WS_SCOPE` in shared/routes.ts")
    return dict(re.findall(r"(\w+):\s*'([^']+)'", m.group(1)))


def _trace_export_scopes(trace_export_ts: str) -> dict[str, str]:
    """`TRACE_EXPORT_SCOPE` — the worker↔backend frames that ask the backend to
    build a trace and answer with where it landed. Python cannot run the
    transforms itself, so these two strings are the whole route to a trace."""
    m = re.search(
        r"export const TRACE_EXPORT_SCOPE = \{(.*?)\n\} as const",
        trace_export_ts,
        re.DOTALL,
    )
    if not m:
        raise SystemExit(
            "could not find `TRACE_EXPORT_SCOPE` in shared/trace-export.ts"
        )
    return dict(re.findall(r"(\w+):\s*'([^']+)'", m.group(1)))


def _api_route(source_ts: str, const_name: str, key: str, file_label: str) -> str:
    """One route of a shared `export const X_API = { ... } as const` block; Python cannot import shared."""
    m = re.search(rf"export const {const_name} = \{{(.*?)\}} as const", source_ts, re.DOTALL)
    if not m:
        raise SystemExit(f"could not find `{const_name}` in shared/{file_label}")
    got = re.search(rf"{key}:\s*'([^']+)'", m.group(1))
    if not got:
        raise SystemExit(f"`{const_name}` has no `{key}` route")
    return got.group(1)


def _worker_query(routes_ts: str) -> dict[str, str]:
    """Query-param names on the worker upgrade.

    Generated rather than written by hand for the same reason the scopes are:
    the backend decides whether to keep or wipe accumulated run state by reading
    these exact keys, and a name that drifts loses that state silently — every
    connect reads as a new run, which is indistinguishable from working.
    """
    m = re.search(
        r"export const WORKER_WS_QUERY = \{(.*?)\n\} as const", routes_ts, re.DOTALL
    )
    if not m:
        raise SystemExit("could not find `WORKER_WS_QUERY` in shared/routes.ts")
    return dict(re.findall(r"(\w+):\s*'([^']+)'", m.group(1)))


def _runner_env(runner_ts: str, key: str) -> str:
    """An env var the backend and a run's processes tell each other apart by."""
    m = re.search(rf"\b{key}:\s*'([^']+)'", runner_ts)
    if not m:
        raise SystemExit(f"could not find `RUNNER_ENV.{key}` in shared/runner.ts")
    return m.group(1)


def _rerun_slot(runner_ts: str) -> dict[str, str]:
    """Slots the backend substitutes into a ``rerunCommand``.

    Generated because the adapter WRITES the slot and the backend READS it. A
    drifted name is not a type error on either side: the template keeps a
    literal ``{{...}}``, the shell hands it to pytest as a file name, and the
    rerun fails as a collection error naming a path nobody wrote.
    """
    m = re.search(
        r"export const RERUN_SLOT = \{(.*?)\n\} as const", runner_ts, re.DOTALL
    )
    if not m:
        raise SystemExit("could not find `RERUN_SLOT` in shared/runner.ts")
    return dict(re.findall(r"(\w+):\s*'([^']+)'", m.group(1)))


def _reuse_env(runner_ts: str) -> dict[str, str]:
    """Env vars the backend sets on a rerun child to point it at itself.

    Generated because only the backend writes them and only an adapter reads
    them. A name that drifts is silent in the worst way: the child launches a
    SECOND dashboard and reports into it, so the rerun looks like it worked
    while the window the user clicked in stays empty.
    """
    m = re.search(
        r"export const REUSE_ENV = \{(.*?)\n\} as const", runner_ts, re.DOTALL
    )
    if not m:
        raise SystemExit("could not find `REUSE_ENV` in shared/runner.ts")
    return dict(re.findall(r"(\w+):\s*'([^']+)'", m.group(1)))


def _runner_cwd_env(runner_ts: str) -> str:
    """The env var naming the directory the backend spawns a rerun in."""
    m = re.search(r"RUNNER_CWD:\s*'([^']+)'", runner_ts)
    if not m:
        raise SystemExit("could not find `RUNNER_ENV.RUNNER_CWD` in shared/runner.ts")
    return m.group(1)


def _action_commands(schema_path: Path) -> dict[str, list[str]]:
    """The runner-native command names the capture gate reads, evaluated from
    shared's ``skipsCapture`` by ``wire-schema.ts`` rather than restated here.

    Generated because a name that drifts is silent: a read missing from the
    read-only set is captured on every poll, and a page change missing from it
    is never captured, so its row shows the page before it.
    """
    if not schema_path.exists():
        raise SystemExit(
            f"{schema_path} is missing: run `npx tsx scripts/wire-schema.ts` in packages/shared"
        )
    sets = json.loads(schema_path.read_text()).get("actionCommands")
    if not sets or "readOnly" not in sets or "mapped" not in sets:
        raise SystemExit(
            "contract drift: `actionCommands` is missing from wire-schema.json; "
            "regenerate it with packages/shared/scripts/wire-schema.ts"
        )
    return sets


def _test_runner_ids(types_ts: str) -> list[str]:
    m = re.search(r"export const TEST_RUNNER_IDS = \[(.*?)\] as const", types_ts, re.DOTALL)
    if not m:
        raise SystemExit("could not find `TEST_RUNNER_IDS` in shared/types.ts")
    return re.findall(r"'([^']+)'", m.group(1))


def _page_resource_constants(page_resources_ts: str) -> dict:
    """The trace-resources modes, default and bounds the Python adapter applies itself."""
    modes = re.search(r"export type TraceResourcesMode = ([^\n]+)", page_resources_ts)
    default = re.search(
        r"export const DEFAULT_TRACE_RESOURCES: TraceResourcesMode = '([^']+)'",
        page_resources_ts,
    )
    numbers = {
        name: re.search(rf"export const {name} = ([0-9_]+)", page_resources_ts)
        for name in (
            "PAGE_RESOURCE_SETTLE_TIMEOUT_MS",
            "PAGE_RESOURCE_SETTLE_POLL_MS",
            "MAX_STORED_RESOURCE_KEYS",
        )
    }
    if not modes or not default or not all(numbers.values()):
        raise SystemExit("could not read the page-resource constants in shared/page-resources.ts")
    return {
        "modes": re.findall(r"'([^']+)'", modes.group(1)),
        "default": default.group(1),
        **{name: int(m.group(1).replace("_", "")) for name, m in numbers.items()},
    }


def _page_body_constants(page_bodies_ts: str) -> dict:
    """The cap and ceiling the Python adapter applies to page bodies read over BiDi."""
    numbers = {
        name: re.search(rf"export const {name} = ([0-9_]+)", page_bodies_ts)
        for name in ("PAGE_BODY_MAX_BYTES", "PAGE_BODY_TIMEOUT_MS")
    }
    if not all(numbers.values()):
        raise SystemExit("could not read the page-body constants in shared/page-bodies.ts")
    return {name: int(m.group(1).replace("_", "")) for name, m in numbers.items()}


def _screencast_poll_interval_ms(types_ts: str) -> int:
    """The JS adapters' screenshot poll interval, which paces this adapter's read frames."""
    m = re.search(
        r"export const SCREENCAST_DEFAULTS[^=]*= \{[^}]*?pollIntervalMs: ([0-9_]+)",
        types_ts,
        re.DOTALL,
    )
    if not m:
        raise SystemExit("could not find `SCREENCAST_DEFAULTS.pollIntervalMs` in shared/types.ts")
    return int(m.group(1).replace("_", ""))


def _native_platforms(device_ts: str) -> list[str]:
    m = re.search(r"export const NATIVE_PLATFORMS = \[(.*?)\] as const", device_ts, re.DOTALL)
    if not m:
        raise SystemExit("could not find `NATIVE_PLATFORMS` in shared/device.ts")
    return re.findall(r"'([^']+)'", m.group(1))


def _page_source_key(types_ts: str) -> str:
    m = re.search(r"export const ACTION_SNAPSHOT_PAGE_SOURCE_KEY =\s*'([^']+)'", types_ts)
    if not m:
        raise SystemExit("could not find `ACTION_SNAPSHOT_PAGE_SOURCE_KEY` in shared/types.ts")
    return m.group(1)


class _TypedDictWriter:
    """Renders ``wire-schema.json``'s ``$defs`` as TypedDicts.

    Required and optional keys are split across a base class and a
    ``total=False`` subclass because ``typing.Required`` needs Python 3.11 and
    the package supports 3.10. An inline object becomes a class named after its
    owner and key, since a TypedDict field cannot hold an anonymous shape.
    """

    def __init__(self, defs: dict) -> None:
        self._defs = defs
        self._classes: dict[str, str] = {}

    def render(self) -> str:
        for name, schema in self._defs.items():
            self._class(name, schema)
        names = sorted(self._classes)
        lines = [
            "# GENERATED by scripts/gen_contract.py from packages/shared/wire-schema.json.",
            "# Do not edit by hand — run the script to regenerate.",
            "from __future__ import annotations",
            "",
            "from typing import Any, Dict, List, Literal, Optional, TypedDict, Union",
            "",
            f"__all__ = {names!r}",
        ]
        for name in names:
            lines += ["", "", self._classes[name]]
        return "\n".join(lines) + "\n"

    def _class(self, name: str, schema: dict) -> None:
        if name in self._classes:
            raise SystemExit(f"wire schema: two shapes both want the name {name}")
        self._classes[name] = ""
        props = schema.get("properties", {})
        required = set(schema.get("required", []))
        fields = {}
        for key, prop in props.items():
            if not key.isidentifier() or keyword.iskeyword(key):
                raise SystemExit(f"wire schema: {name}.{key} is not a Python identifier")
            fields[key] = self._type(prop, name + key[:1].upper() + key[1:])
        req = [f"    {k}: {t}" for k, t in fields.items() if k in required]
        opt = [f"    {k}: {t}" for k, t in fields.items() if k not in required]
        if req and opt:
            body = (
                f"class _{name}Required(TypedDict):\n" + "\n".join(req) + "\n\n\n"
                f"class {name}(_{name}Required, total=False):\n" + "\n".join(opt)
            )
        elif req:
            body = f"class {name}(TypedDict):\n" + "\n".join(req)
        else:
            body = f"class {name}(TypedDict, total=False):\n" + ("\n".join(opt) or "    pass")
        self._classes[name] = body

    def _type(self, schema: dict, inline_name: str) -> str:
        if "$ref" in schema:
            return schema["$ref"].rsplit("/", 1)[-1]
        if "anyOf" in schema:
            parts = [self._type(s, inline_name) for s in schema["anyOf"]]
            rest = [p for p in parts if p != "None"]
            inner = rest[0] if len(rest) == 1 else f"Union[{', '.join(rest)}]"
            return f"Optional[{inner}]" if len(rest) < len(parts) else inner
        if "enum" in schema:
            return f"Literal[{', '.join(repr(v) for v in schema['enum'])}]"
        if "const" in schema:
            return f"Literal[{schema['const']!r}]"
        kind = schema.get("type")
        if kind is None:
            return "Any"
        if kind == "array":
            return f"List[{self._type(schema['items'], inline_name)}]"
        if kind == "object":
            if "properties" in schema:
                self._class(inline_name, schema)
                return inline_name
            extra = schema.get("additionalProperties")
            value = self._type(extra, inline_name) if isinstance(extra, dict) else "Any"
            return f"Dict[str, {value}]"
        primitives = {"string": "str", "number": "float", "boolean": "bool", "null": "None"}
        if kind not in primitives:
            raise SystemExit(f"wire schema: unsupported type {kind!r} for {inline_name}")
        return primitives[kind]


def _wire_types(schema_path: Path) -> str:
    if not schema_path.exists():
        raise SystemExit(
            f"{schema_path} is missing: run `pnpm --filter @wdio/devtools-shared gen:wire-schema`"
        )
    return _TypedDictWriter(json.loads(schema_path.read_text())["$defs"]).render()


def _order_constants(order_ts: str) -> dict[str, str]:
    found: dict[str, str] = {}
    for name in ORDER_STRING_CONSTANTS:
        m = re.search(rf"export const {name} =\s*'([^']*)'", order_ts)
        if not m:
            raise SystemExit(f"could not find `{name}` in shared/order-events.ts")
        found[name] = m.group(1)
    settle = re.search(r"export const ORDER_REPLAY_SETTLE_MS = ([0-9_]+)", order_ts)
    if not settle:
        raise SystemExit("could not find `ORDER_REPLAY_SETTLE_MS` in shared/order-events.ts")
    found["ORDER_REPLAY_SETTLE_S"] = str(int(settle.group(1).replace("_", "")) / 1000)
    return found


def _guard_constants(guard_ts: str) -> dict[str, str]:
    found: dict[str, str] = {}
    for name in GUARD_STRING_CONSTANTS:
        m = re.search(rf"export const {name} =\s*'([^']*)'", guard_ts)
        if not m:
            raise SystemExit(f"could not find `{name}` in shared/replay-guard.ts")
        found[name] = json.dumps(m.group(1))
    for name in GUARD_NUMBER_CONSTANTS:
        m = re.search(rf"export const {name} = ([0-9_]+)", guard_ts)
        if not m:
            raise SystemExit(f"could not find `{name}` in shared/replay-guard.ts")
        found[name] = str(int(m.group(1).replace("_", "")))
    return found


def main() -> int:
    root = _repo_root()
    shared = root / "packages" / "shared"
    version = _shared_version(shared)
    types_ts = (shared / "src" / "types.ts").read_text()
    data_keys = _trace_log_keys(types_ts)
    runner_ids = _test_runner_ids(types_ts)
    page_source_key = _page_source_key(types_ts)
    def route(file_name: str, const_name: str, key: str) -> str:
        return _api_route((shared / "src" / file_name).read_text(), const_name, key, file_name)

    collector_ts = (shared / "src" / "collector.ts").read_text()
    collector_path = route("collector.ts", "COLLECTOR_API", "get")
    drain_rounds = re.search(r"export const MAX_TRACE_DRAIN_ROUNDS = ([0-9_]+)", collector_ts)
    if not drain_rounds:
        raise SystemExit("could not find `MAX_TRACE_DRAIN_ROUNDS` in shared/collector.ts")
    baseline_responses_path = route("baseline.ts", "BASELINE_API", "responses")
    responses_timeout = re.search(
        r"export const BASELINE_RESPONSES_TIMEOUT_MS = ([0-9_]+)", (shared / "src" / "baseline.ts").read_text()
    )
    if not responses_timeout:
        raise SystemExit("could not find `BASELINE_RESPONSES_TIMEOUT_MS` in shared/baseline.ts")
    element_scripts_path = route("element-scripts.ts", "ELEMENT_SCRIPTS_API", "get")
    page_scripts_path = route("page-scripts.ts", "PAGE_SCRIPTS_API", "get")
    live_status_path = route("live.ts", "LIVE_API", "status")
    live_mcp_path = route("live.ts", "LIVE_API", "mcp")
    trace_export = _trace_export_scopes(
        (shared / "src" / "trace-export.ts").read_text()
    )
    routes_ts = (shared / "src" / "routes.ts").read_text()
    control = _ws_scopes(routes_ts)
    worker_query = _worker_query(routes_ts)
    native_platforms = _native_platforms((shared / "src" / "device.ts").read_text())
    page_resources = _page_resource_constants(
        (shared / "src" / "page-resources.ts").read_text()
    )
    page_bodies = _page_body_constants((shared / "src" / "page-bodies.ts").read_text())
    screencast_poll_interval_ms = _screencast_poll_interval_ms(
        (shared / "src" / "types.ts").read_text()
    )
    runner_ts = (shared / "src" / "runner.ts").read_text()
    run_id_env = _runner_env(runner_ts, "RUN_ID")
    rerun_env = _runner_env(runner_ts, "RERUN")
    rerun_slot = _rerun_slot(runner_ts)
    runner_cwd_env = _runner_cwd_env(runner_ts)
    reuse_env = _reuse_env(runner_ts)
    action_commands = _action_commands(shared / "wire-schema.json")
    order = _order_constants((shared / "src" / "order-events.ts").read_text())
    guard = _guard_constants((shared / "src" / "replay-guard.ts").read_text())

    # Drift-guard.
    missing = [v for v in REQUIRED_DATA_SCOPES.values() if v not in data_keys]
    if missing:
        raise SystemExit(
            f"contract drift: scope(s) {missing} no longer in shared TraceLog "
            f"(present: {data_keys}). Update the adapter or shared."
        )

    if "runId" not in worker_query:
        raise SystemExit(
            "contract drift: `runId` is no longer a key of shared "
            f"WORKER_WS_QUERY (present: {sorted(worker_query)}). The worker "
            "socket carries it, and without it every connect reads as a new run."
        )

    missing_control = [
        v for v in REQUIRED_CONTROL_SCOPES.values() if v not in control.values()
    ]
    if missing_control:
        raise SystemExit(
            f"contract drift: control scope(s) {missing_control} no longer in "
            f"shared WS_SCOPE (present: {sorted(control.values())})."
        )

    if not {"testId", "parallel"} <= set(rerun_slot):
        raise SystemExit(
            "contract drift: `testId` or `parallel` is no longer a key of shared RERUN_SLOT "
            f"(present: {sorted(rerun_slot)}). The rerun template selects by "
            "pytest nodeid, and no other slot is substituted verbatim."
        )

    missing_reuse = [
        k
        for k in (
            "REUSE",
            "HOST",
            "PORT",
            "LAUNCH_COMMAND",
            "PARALLEL_COMMAND",
            "SHARE",
            "REPLAY_FROM",
        )
        if k not in reuse_env
    ]
    if missing_reuse:
        raise SystemExit(
            f"contract drift: REUSE_ENV key(s) {missing_reuse} no longer in "
            f"shared (present: {sorted(reuse_env)}). REUSE/HOST/PORT are how "
            "a rerun child reports into the dashboard that launched it, and "
            "LAUNCH_COMMAND is how it publishes a Run-all that is not "
            "narrowed to the one test it was spawned for, as PARALLEL_COMMAND "
            "is for several suites at once. SHARE is the part of such a run "
            "this process takes. REPLAY_FROM names "
            "the preserved test whose recorded responses a replayed rerun serves."
        )

    missing_export = [k for k in ("request", "result") if k not in trace_export]
    if missing_export:
        raise SystemExit(
            f"contract drift: TRACE_EXPORT_SCOPE key(s) {missing_export} no "
            f"longer in shared (present: {sorted(trace_export)}). Python has no "
            "other route to a trace — it cannot run the transforms itself."
        )

    if REQUIRED_RUNNER_ID not in runner_ids:
        raise SystemExit(
            f"contract drift: runner id {REQUIRED_RUNNER_ID!r} is no longer in "
            f"shared TEST_RUNNER_IDS (present: {runner_ids}). Update the adapter "
            "or shared."
        )

    lines = [
        "# GENERATED by scripts/gen_contract.py from packages/shared.",
        "# Do not edit by hand — run the script to regenerate.",
        f'CONTRACT_VERSION = "{version}"',
        "",
    ]
    for const, value in REQUIRED_DATA_SCOPES.items():
        lines.append(f'{const} = "{value}"')
    for const, value in REQUIRED_CONTROL_SCOPES.items():
        lines.append(f'{const} = "{value}"')
    lines += [
        "",
        f"DATA_SCOPES = frozenset({sorted(data_keys)!r})",
        f"READ_ONLY_COMMANDS = frozenset({action_commands['readOnly']!r})",
        f"MAPPED_COMMANDS = frozenset({action_commands['mapped']!r})",
        f"CONTROL_SCOPES = frozenset({sorted(control.values())!r})",
        "",
        f'COLLECTOR_PATH = "{collector_path}"',
        f'ELEMENT_SCRIPTS_PATH = "{element_scripts_path}"',
        f'PAGE_SCRIPTS_PATH = "{page_scripts_path}"',
        f'LIVE_STATUS_PATH = "{live_status_path}"',
        f'LIVE_MCP_PATH = "{live_mcp_path}"',
        f'RUNNER_ID = "{REQUIRED_RUNNER_ID}"',
        f"TEST_RUNNER_IDS = frozenset({sorted(runner_ids)!r})",
        f"NATIVE_PLATFORMS = frozenset({sorted(native_platforms)!r})",
        f'ACTION_SNAPSHOT_PAGE_SOURCE_KEY = "{page_source_key}"',
        "",
        f'WORKER_QUERY_RUN_ID = "{worker_query["runId"]}"',
        f'ENV_RUN_ID = "{run_id_env}"',
        f'WORKER_QUERY_RERUN = "{worker_query["rerun"]}"',
        f'ENV_RERUN = "{rerun_env}"',
        "",
        f'RERUN_SLOT_TEST_ID = "{rerun_slot["testId"]}"',
        f'RERUN_SLOT_PARALLEL = "{rerun_slot["parallel"]}"',
        f'ENV_RUNNER_CWD = "{runner_cwd_env}"',
        "",
        f'SCOPE_TRACE_EXPORT = "{trace_export["request"]}"',
        f'SCOPE_TRACE_EXPORTED = "{trace_export["result"]}"',
        "",
        f'ENV_REUSE = "{reuse_env["REUSE"]}"',
        f'ENV_REUSE_HOST = "{reuse_env["HOST"]}"',
        f'ENV_REUSE_PORT = "{reuse_env["PORT"]}"',
        f'ENV_LAUNCH_COMMAND = "{reuse_env["LAUNCH_COMMAND"]}"',
        f'ENV_PARALLEL_COMMAND = "{reuse_env["PARALLEL_COMMAND"]}"',
        f'ENV_SHARE = "{reuse_env["SHARE"]}"',
        f'ENV_REPLAY_FROM = "{reuse_env["REPLAY_FROM"]}"',
        f'BASELINE_RESPONSES_PATH = "{baseline_responses_path}"',
        f"BASELINE_RESPONSES_TIMEOUT_S = {int(responses_timeout.group(1).replace('_', '')) / 1000}",
        "",
        f"TRACE_RESOURCES_MODES = {tuple(page_resources['modes'])!r}",
        f'DEFAULT_TRACE_RESOURCES = "{page_resources["default"]}"',
        f"PAGE_RESOURCE_SETTLE_TIMEOUT_S = {page_resources['PAGE_RESOURCE_SETTLE_TIMEOUT_MS'] / 1000}",
        f"PAGE_RESOURCE_SETTLE_POLL_S = {page_resources['PAGE_RESOURCE_SETTLE_POLL_MS'] / 1000}",
        f"MAX_STORED_RESOURCE_KEYS = {page_resources['MAX_STORED_RESOURCE_KEYS']}",
        f"SCREENCAST_POLL_INTERVAL_MS = {screencast_poll_interval_ms}",
        f"PAGE_BODY_MAX_BYTES = {page_bodies['PAGE_BODY_MAX_BYTES']}",
        f"PAGE_BODY_TIMEOUT_S = {page_bodies['PAGE_BODY_TIMEOUT_MS'] / 1000}",
        f"MAX_TRACE_DRAIN_ROUNDS = {int(drain_rounds.group(1).replace('_', ''))}",
        "",
        *(f"{name} = {json.dumps(order[name])}" for name in ORDER_STRING_CONSTANTS),
        f"ORDER_REPLAY_SETTLE_S = {order['ORDER_REPLAY_SETTLE_S']}",
        "",
        *(f"{name} = {guard[name]}" for name in (*GUARD_STRING_CONSTANTS, *GUARD_NUMBER_CONSTANTS)),
        "",
    ]
    pkg = shared.parent / "selenium-devtools-py" / "src" / "selenium_devtools"
    out = pkg / "_contract.py"
    out.write_text("\n".join(lines))
    print(f"wrote {out.relative_to(root)}  (contract v{version}, "
          f"{len(data_keys)} data scopes, {len(control)} control scopes)")
    wire = pkg / "_wire_types.py"
    wire.write_text(_wire_types(shared / "wire-schema.json"))
    print(f"wrote {wire.relative_to(root)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
