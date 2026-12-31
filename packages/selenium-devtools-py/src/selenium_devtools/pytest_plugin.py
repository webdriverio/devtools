"""pytest plugin — feeds the suite/test tree to the dashboard.

The analogue of the JS adapter's mocha/jest hooks. Inert unless the run opts in
— ``--devtools``, a ``devtools`` ini option, or ``DEVTOOLS_ENABLE``/``DEVTOOLS_PORT``,
in that precedence — so installing the package never hijacks an unrelated pytest
run. On opt-in it enables capture at session start, stamps per-test timing, and
re-sends the ``suites`` frame as each test reports.
"""

from __future__ import annotations

import logging
import os
import sys
from typing import Dict, List, Optional
from urllib.parse import urlsplit

import pytest

import selenium_devtools as devtools
from . import (
    assertions, frames, instrumentation, network_replay, read_value_locators, rerun, trace_export,
)
from ._contract import ENV_PARALLEL_COMMAND, ENV_REUSE, ENV_REUSE_HOST, ENV_REUSE_PORT, TRACE_RESOURCES_MODES
from .constants import ENV_OPT_IN, ENV_PORT, LOGGER_NAME
from .secret_redaction import SecretEntry
from .utils import now_ms

_log = logging.getLogger(f"{LOGGER_NAME}.pytest")

# The operands of the comparison pytest reported most recently, waiting for the
# hook that reports its outcome. See assertions.ComparisonBuffer.
_comparisons = assertions.ComparisonBuffer()


#: Resolved once in `pytest_configure`. Most hooks — `pytest_runtest_logstart`,
#: `pytest_runtest_logreport` — are handed no `config`, so the answer cannot be
#: recomputed where it is needed.
_enabled = False


def pytest_addoption(parser) -> None:  # noqa: ANN001
    """Register the CLI flags and ini options that switch capture on.

    `default=None` on all four, so "not given" is distinguishable from "given
    false" — that is what makes CLI -> ini -> env a real precedence chain rather
    than three sources ORed together.

    No `--no-devtools`: pytest's own `-o devtools=false` already overrides an ini
    option for one run, and a second spelling of the same thing is a second
    thing to keep consistent.
    """
    group = parser.getgroup("devtools", "WebdriverIO DevTools")
    group.addoption(
        "--devtools",
        action="store_true",
        default=None,
        help="Capture this run for the DevTools dashboard.",
    )
    group.addoption(
        "--devtools-trace",
        action="store_true",
        default=None,
        help="Write a trace archive instead of opening a dashboard. Implies --devtools.",
    )
    group.addoption(
        "--devtools-trace-granularity",
        default=None,
        choices=("session", "test"),
        help="One trace archive per run (default) or one per test. Implies --devtools-trace.",
    )
    group.addoption(
        "--devtools-trace-resources",
        default=None,
        choices=TRACE_RESOURCES_MODES,
        help="Store the page's stylesheets and fonts in the trace (styles, default) or nothing (none).",
    )
    group.addoption(
        "--devtools-trace-policy",
        default=None,
        help="Which runs keep their trace archive. Implies --devtools-trace.",
    )
    group.addoption(
        "--devtools-mcp",
        action="store_true",
        default=None,
        help="Let an AI use the live dashboard over MCP (npx -y -p @wdio/devtools-backend devtools-mcp).",
    )
    group.addoption(
        "--devtools-parallel",
        type=int,
        default=None,
        help="How many suites the live dashboard runs at once when it reruns several (default 3).",
    )
    group.addoption(
        "--devtools-no-watch",
        action="store_true",
        default=None,
        help="Do not run what the live dashboard reran last again when a source file is saved.",
    )
    group.addoption(
        "--devtools-record-order",
        action="store_true",
        default=None,
        help="Record the order each page saw its answers, timers and input in, for ordered replay.",
    )
    group.addoption(
        "--devtools-no-mask-inputs",
        action="store_true",
        default=None,
        help="Leave password fields unmasked in the replayed page.",
    )
    group.addoption(
        "--devtools-mask-selector",
        action="append",
        default=None,
        help="Also mask the text and value of elements matching this CSS selector in the replayed page. Repeatable.",
    )
    group.addoption(
        "--devtools-secret",
        action="append",
        default=None,
        help="A value replaced by •••• in everything the dashboard and the trace receive. Repeatable.",
    )
    group.addoption(
        "--devtools-secret-env",
        action="append",
        default=None,
        help="The name of an environment variable whose value is redacted like --devtools-secret. Repeatable.",
    )
    parser.addini(
        "devtools_secret_envs",
        "Names of environment variables whose values are redacted from the dashboard and the trace, one per line.",
        type="linelist",
        default=None,
    )
    parser.addini(
        "devtools_mcp",
        "Let an AI use the live dashboard over MCP: read the run, rerun, Preserve & Rerun, Compare (default false).",
        type="bool",
        default=None,
    )
    parser.addini(
        "devtools_parallel",
        "How many suites the live dashboard runs at once when it reruns several (default 3; 1 runs them in order).",
        default=None,
    )
    parser.addini(
        "devtools_watch",
        "Run what the live dashboard reran last again when a source file is saved (default true).",
        type="bool",
        default=None,
    )
    parser.addini(
        "devtools_record_order",
        "Record the order each page saw its answers, timers and input in, for ordered replay (default false).",
        type="bool",
        default=None,
    )
    parser.addini(
        "devtools_mask_inputs",
        "Mask password fields in the replayed page (default true).",
        type="bool",
        default=None,
    )
    parser.addini(
        "devtools_mask_selectors",
        "CSS selectors whose elements have their text and value masked in the replayed page, one per line.",
        type="linelist",
        default=None,
    )
    parser.addini(
        "devtools",
        "Capture pytest runs for the DevTools dashboard.",
        type="bool",
        default=None,
    )
    parser.addini(
        "devtools_trace",
        "Write a trace archive instead of opening a dashboard. Implies devtools.",
        type="bool",
        default=None,
    )
    parser.addini(
        "devtools_trace_policy",
        "Which runs keep their trace archive. Implies devtools_trace.",
        default=None,
    )
    parser.addini(
        "devtools_trace_granularity",
        "One trace archive per run, or one per test. Implies devtools_trace.",
        default=None,
    )
    parser.addini(
        "devtools_trace_resources",
        "Page resources a trace stores: styles (default) or none.",
        default=None,
    )


def _ini_raw(config, name: str):  # noqa: ANN001, ANN201
    """An ini option exactly as the project wrote it, or None when unset."""
    try:
        value = config.getini(name)
    except (ValueError, KeyError):  # option not registered (another plugin's parser)
        return None
    # pytest 7 and early 8 answer an unset bool or linelist ini with [] rather than its None default.
    return None if value is None or value == "" or value == [] else value


def _ini(config, name: str) -> Optional[bool]:  # noqa: ANN001
    """A BOOLEAN ini option's value, or None when the project did not set it.

    Only for options registered `type="bool"`. A string option read through here
    would come back as `True` rather than its value.
    """
    value = _ini_raw(config, name)
    return None if value is None else bool(value)


def _resolve_trace_granularity(config) -> Optional[str]:  # noqa: ANN001
    """One archive per run or per test: CLI, else ini, else undecided."""
    cli = config.getoption("--devtools-trace-granularity", None)
    if cli:
        return str(cli)
    value = _ini_raw(config, "devtools_trace_granularity")
    return str(value) if value else None


def _resolve_trace_resources(config) -> Optional[str]:  # noqa: ANN001
    """Which page resources a trace stores: CLI, else ini, else undecided (`enable()` reads the env); an unset ini read as ``[]`` is unset."""
    cli = config.getoption("--devtools-trace-resources", None)
    if cli:
        return str(cli)
    value = _ini_raw(config, "devtools_trace_resources")
    return str(value) if value and value != [] else None


def _resolve_trace_policy(config) -> Optional[str]:  # noqa: ANN001
    """Which runs keep their archive: CLI, else ini, else undecided.

    None rather than a default, so `enable()` still reads DEVTOOLS_TRACE_POLICY
    and validates the value in one place instead of two.
    """
    cli = config.getoption("--devtools-trace-policy", None)
    if cli:
        return str(cli)
    value = _ini_raw(config, "devtools_trace_policy")
    return str(value) if value else None


def _resolve_mask_inputs(config) -> Optional[bool]:  # noqa: ANN001
    """Whether password fields are masked: CLI, else ini, else undecided (``enable()`` reads the environment)."""
    if config.getoption("--devtools-no-mask-inputs", None):
        return False
    return _ini(config, "devtools_mask_inputs")


def _resolve_mcp(config) -> Optional[bool]:  # noqa: ANN001
    """Whether an AI may use the dashboard over MCP: CLI, else ini, else undecided (``enable()`` reads the environment)."""
    if config.getoption("--devtools-mcp", None):
        return True
    return _ini(config, "devtools_mcp")


def _resolve_parallel(config):  # noqa: ANN001, ANN202
    """How many suites the dashboard runs at once: CLI, else ini, else undecided (``enable()`` reads the environment)."""
    cli = config.getoption("--devtools-parallel", None)
    return _ini_raw(config, "devtools_parallel") if cli is None else cli


def _resolve_watch(config) -> Optional[bool]:  # noqa: ANN001
    """Whether a save reruns what the dashboard reran last: CLI, else ini, else undecided (``enable()`` reads the environment)."""
    if config.getoption("--devtools-no-watch", None):
        return False
    return _ini(config, "devtools_watch")


def _resolve_record_order(config) -> Optional[bool]:  # noqa: ANN001
    """Whether the page's event order is recorded: CLI, else ini, else undecided (``enable()`` reads the environment)."""
    if config.getoption("--devtools-record-order", None):
        return True
    return _ini(config, "devtools_record_order")


def _resolve_mask_selectors(config) -> Optional[List[str]]:  # noqa: ANN001
    """Selectors to mask: CLI, else ini, else undecided."""
    cli = config.getoption("--devtools-mask-selector", None)
    if cli:
        return [str(s) for s in cli]
    value = _ini_raw(config, "devtools_mask_selectors")
    return [str(s) for s in value] if value else None


def _resolve_secrets(config) -> Optional[List[SecretEntry]]:  # noqa: ANN001
    """Secrets from the CLI, else env names from ini, else undecided (``enable()`` reads the environment)."""
    literals = config.getoption("--devtools-secret", None) or []
    names = config.getoption("--devtools-secret-env", None) or []
    if literals or names:
        return [str(s) for s in literals] + [{"env": str(n)} for n in names]
    value = _ini_raw(config, "devtools_secret_envs")
    return [{"env": str(n)} for n in value] if value else None


def _overridden(config, name: str) -> bool:  # noqa: ANN001
    """Whether `-o name=...` set this ini option for this run.

    pytest folds `-o` into `getini`, so this is the only way to tell a value
    typed on the command line from one the project committed.
    """
    for entry in config.getoption("override_ini", None) or ():
        key, sep, _ = str(entry).partition("=")
        if sep and key.strip() == name:
            return True
    return False


_TRACE_SETTINGS = ("devtools_trace_policy", "devtools_trace_granularity")


def _trace_implied(config, *, cli: bool) -> bool:  # noqa: ANN001
    """Whether a policy or granularity was named on the CLI side (flags or `-o`),
    or, with `cli=False`, in the ini file."""
    if cli and (
        config.getoption("--devtools-trace-policy", None)
        or config.getoption("--devtools-trace-granularity", None)
    ):
        return True
    return any(
        _ini_raw(config, name) and _overridden(config, name) == cli
        for name in _TRACE_SETTINGS
    )


def _resolve_trace(config) -> Optional[bool]:  # noqa: ANN001
    """Whether this run writes a trace archive.

    Levels, highest first: the command line (`--devtools-trace*` flags and
    `-o`), the ini file, then DEVTOOLS_TRACE (read by `enable()`, which is why
    an undecided run returns None). A policy or granularity only means anything
    in trace mode, so naming one implies it; an explicit `devtools_trace` value
    beats that implication at its own level and below, never above.
    """
    if config.getoption("--devtools-trace", None):
        return True
    explicit = _ini(config, "devtools_trace")
    if explicit is not None and _overridden(config, "devtools_trace"):
        return explicit
    if _trace_implied(config, cli=True):
        return True
    if explicit is not None:
        return explicit
    return True if _trace_implied(config, cli=False) else None


def _warn_if_trace_settings_unused(config, trace: Optional[bool]) -> None:  # noqa: ANN001
    """Say so when an explicit `devtools_trace = false` leaves a named policy or
    granularity with nothing to act on: naming one must never silently do
    nothing, and the archive that never appears is otherwise the only symptom."""
    if trace is not False:
        return
    named = [
        name
        for name, value in (
            ("devtools_trace_policy", _resolve_trace_policy(config)),
            ("devtools_trace_granularity", _resolve_trace_granularity(config)),
        )
        if value
    ]
    if named:
        _log.warning(
            "devtools_trace is false, so %s has no effect; this run streams "
            "to the live dashboard",
            " and ".join(named),
        )


def _resolve_enabled(config) -> bool:  # noqa: ANN001
    """Whether to capture at all: CLI, else ini, else the environment.

    Asking for a trace is asking for capture, so `--devtools-trace` and
    `devtools_trace` imply it. DEVTOOLS_TRACE deliberately does NOT: it is a
    mode fallback that a user may have exported for their own scripts, and
    reading it as an opt-in would capture pytest runs they never asked for.
    """
    # Nothing runs under --collect-only, so there is nothing to capture: opting
    # in would still launch a backend and open a dashboard window, and leave it
    # sitting empty for a run that never happened.
    if config.getoption("--collect-only", False):
        return False
    if config.getoption("--devtools", None) or config.getoption(
        "--devtools-trace", None
    ):
        return True
    # A policy or granularity opts in only while it still selects trace mode: an
    # explicit `devtools_trace = false` leaves it with nothing to do.
    if (
        _trace_implied(config, cli=True) or _trace_implied(config, cli=False)
    ) and _resolve_trace(config):
        return True
    for name in ("devtools", "devtools_trace"):
        value = _ini(config, name)
        if value is not None:
            if value:
                return True
            # An explicit `devtools = false` is the project's answer; the
            # environment does not get to overturn it.
            if name == "devtools":
                return False
    return bool(os.environ.get(ENV_OPT_IN) or os.environ.get(ENV_PORT))


def _opted_in() -> bool:
    return _enabled


def _teardown_unused_run() -> None:
    """Undo an opt-in for a run that turned out to have nothing to capture.

    Closes the dashboard window and drops every later hook out, so the run ends
    the way it would have without the flag. `disable()` exports nothing here —
    the backend refuses a trace with no commands, console or network.
    """
    global _enabled
    _enabled = False
    _log.info("no tests collected; capture is off for this run")
    try:
        devtools.disable()
    except Exception as exc:  # noqa: BLE001 — teardown must never fail a run
        _log.debug("could not tear down an unused run: %s", exc)


def _rolled_up_state(tests: list, suites: list) -> str:
    """A group is failed if anything under it failed, else running while any
    child still has work left, else its children's outcome. Mirrors how the JS
    reporters roll a describe block up. A group is only `pending` while NONE of
    its children has started — one finished test makes the group in-progress."""
    states = [t["state"] for t in tests] + [s["state"] for s in suites]
    if "failed" in states:
        return "failed"
    if "running" in states:
        return "running"
    if "pending" in states:
        return "pending" if all(s == "pending" for s in states) else "running"
    return "passed" if "passed" in states else "skipped"


#: Where a report carries what its test raised.
REPORTED_ERROR = "devtools_error"


class _SuiteRegistry:
    """Builds the SuiteStats[] tree the dashboard expects.

    pytest has no describe/it blocks: a module groups tests, and a CLASS groups
    them one level deeper. `report.location` flattens that middle level into the
    name (`TestLogin.test_valid`), so the class is split back out of the nodeid
    (`file::Class::test`) into a nested suite — otherwise a class-based suite
    renders as flat rows under the file, while the equivalent mocha `describe`
    nests.
    """

    def __init__(self) -> None:
        self._suites: Dict[str, dict] = {}
        self._classes: Dict[str, dict] = {}
        self._tests: Dict[str, dict] = {}
        self._starts: Dict[str, int] = {}
        self._errors: Dict[str, dict] = {}

    def mark_start(self, nodeid: str) -> None:
        self._starts.setdefault(nodeid, now_ms())

    def note_error(self, report) -> None:  # noqa: ANN001
        """Keep why the test failed: of a body and a teardown that both did, the body."""
        if not report.failed and report.when != "teardown":
            self._errors.pop(report.nodeid, None)
        error = getattr(report, REPORTED_ERROR, None)
        if error and (report.when != "teardown" or report.nodeid not in self._errors):
            self._errors[report.nodeid] = error

    def record(
        self,
        nodeid: str,
        file: str,
        name: str,
        line: int,
        state: str,
        abs_file: Optional[str] = None,
    ) -> None:
        # `file` is pytest's rootdir-relative path: it prefixes every nodeid, so
        # it stays the grouping key and the readable title. `abs_file` is the
        # same file resolved absolutely, and is what goes on the wire — the
        # `sources` map is keyed by each command's absolute callSource, and the
        # app pairs the two by exact path, so a relative one leaves the Source
        # tab reporting the file as never captured the moment a test is picked.
        path = abs_file or file
        # Sibling position is the SOURCE LINE, never this run's collection
        # index. pytest runs in collection order and interleaves module-level
        # tests with classes, which the tree's default (a suite's own tests,
        # then its nested suites) cannot express — but an index describes only
        # the collection it came from. A rerun collects one test, so its index
        # is 0 and the row jumps to the top of its file, taking the class suite
        # it used to sit below with it. A line is a property of the test, so it
        # survives a partial collection; within a module pytest collects in
        # definition order, so the two agree wherever both are meaningful.
        position = line
        # `_starts` is only populated once the test actually starts, so a test
        # recorded at COLLECTION does not freeze a start time it never had.
        start = self._starts.get(nodeid, now_ms())
        done = state not in ("pending", "running")
        end = now_ms() if done else start
        file_suite = self._suites.setdefault(
            file,
            frames.suite_stats(uid=file, title=file, file=path,
                               start_ms=start, tests=[]),
        )
        # `file::Class::test` has a class; `file::test` does not. Parametrized
        # ids (`test[a-b]`) keep their brackets in the leaf, never in the class.
        parts = nodeid.split("::")
        class_name = parts[1] if len(parts) > 2 else None
        # The name pytest reports is `Class.test` for a method; the leaf row
        # shows just the test, since the class is now its own node.
        title = name.split(".", 1)[1] if class_name and "." in name else name

        parent_uid = f"{file}::{class_name}" if class_name else file
        parent_title = class_name or file
        self._tests[nodeid] = frames.test_stats(
            uid=nodeid,
            title=title,
            full_title=f"{file} › {name}",
            parent=parent_title,
            state=state,
            file=path,
            start_ms=start,
            end_ms=end,
            call_source=f"{path}:{line + 1}",
            order=position,
            error=self._errors.get(nodeid) if state == "failed" else None,
        )
        if class_name:
            class_suite = self._classes.setdefault(
                parent_uid,
                frames.suite_stats(uid=parent_uid, title=class_name, file=path,
                                   start_ms=start, tests=[], order=position),
            )
            class_suite["parent"] = file
            class_suite["fullTitle"] = f"{file} › {class_name}"
            class_suite["tests"] = self._tests_under(parent_uid, depth=3)
            positions = [
                t["order"] for t in class_suite["tests"] if "order" in t
            ]
            if positions:
                class_suite["order"] = min(positions)
            class_suite["end"] = self._tests[nodeid]["end"] if done else None
            class_suite["state"] = _rolled_up_state(class_suite["tests"], [])

        file_suite["tests"] = self._tests_under(file, depth=2)
        file_suite["suites"] = [
            s for uid, s in self._classes.items()
            if uid.split("::", 1)[0] == file
        ]
        file_suite["end"] = self._tests[nodeid]["end"] if done else None
        file_suite["state"] = _rolled_up_state(
            file_suite["tests"], file_suite["suites"]
        )

    def _tests_under(self, prefix: str, *, depth: int) -> list:
        """Tests whose nodeid sits DIRECTLY under `prefix` — `depth` is how many
        `::` segments such a nodeid has, so a class's tests never also count as
        the file's."""
        return [
            t for nid, t in self._tests.items()
            if nid.startswith(f"{prefix}::") and len(nid.split("::")) == depth
        ]

    def snapshot(self) -> list:
        return list(self._suites.values())


_registry = _SuiteRegistry()

#: pytest's rootdir, captured at configure. `report.location[0]` is relative to
#: it, and the dashboard pairs a test with its captured source by exact path.
_rootdir: Optional[str] = None


def _absolute(file: str) -> str:
    """`file` resolved against pytest's rootdir. Already-absolute paths and an
    unknown rootdir both pass through, so this can never make a path worse."""
    if os.path.isabs(file) or not _rootdir:
        return file
    return os.path.normpath(os.path.join(_rootdir, file))

# Note: test-file source capture for the Source tab lives in instrumentation.py
# (keyed by each command's callSource path), so it works for plain scripts too —
# not just pytest. The plugin only owns the suite/test tree.


def _enable_assertion_pass_hook(config) -> None:  # noqa: ANN001
    """Switch on pytest's passing-assertion hook for this run.

    Without it pytest reports only FAILING assertions, so the dashboard would
    show a row for an assertion that broke and nothing for one that held. It is
    off by default because it costs a little speed, and is enabled here rather
    than asked of the user — an option they have to find in their own config to
    make the tool work is an option most people never find.

    Set on `inicfg` and the cache cleared behind it, because `getini` memoizes on
    first read and the rewriter reads it per module during collection, which is
    after this hook.

    A BOOL, not the string an ini file would carry: pytest 9 type-checks the
    value and rejects `"true"` for a bool option. And read back inside the try,
    because that check runs where the value is CONSUMED — during collection, per
    module — so a value pytest will not accept surfaces as a collection error in
    the user's run rather than as a failure here. Reading it now moves the error
    to where it can be undone.
    """
    absent = object()
    previous = config.inicfg.get("enable_assertion_pass_hook", absent)
    try:
        config.inicfg["enable_assertion_pass_hook"] = True
        _forget_ini_cache(config)
        config.getini("enable_assertion_pass_hook")  # validates; may raise
    except Exception as exc:  # noqa: BLE001 — never break the user's run
        if previous is absent:
            config.inicfg.pop("enable_assertion_pass_hook", None)
        else:
            config.inicfg["enable_assertion_pass_hook"] = previous
        _forget_ini_cache(config)
        _log.warning(
            "passing assertions will not be captured — pytest rejected the "
            "assertion-pass hook option: %s",
            exc,
        )


def _forget_ini_cache(config) -> None:  # noqa: ANN001
    """Drop the memoized value so the next `getini` re-reads `inicfg`."""
    cache = getattr(config, "_inicache", None)
    if isinstance(cache, dict):
        cache.pop("enable_assertion_pass_hook", None)


def _configure_rerun(config, rootdir: Optional[str]) -> None:  # noqa: ANN001
    """Hand pytest's own view of its invocation to the rerun builder.

    `invocation_params.args` is the raw argument list and `config.args` the
    file/dir/nodeid arguments pytest resolved out of it — asking pytest which
    were positional is what makes stripping them safe, since inferring it needs
    a table of every option that takes a value. Both are read here, before
    `enable()`, because the directory a rerun spawns in reaches the backend
    through the environment its process inherits.
    """
    params = getattr(config, "invocation_params", None)
    args = list(getattr(params, "args", ()) or ())
    rerun.configure_pytest(
        args=args,
        positionals=list(getattr(config, "args", ()) or ()),
        rootdir=rootdir,
        workers=bool(getattr(config.option, "numprocesses", None)),
    )


#: The key a pytest-xdist worker reports its trace paths under.
_WORKER_TRACES = "selenium_devtools_traces"
#: The key pytest-xdist's controller hands a worker its live dashboard's address under.
_WORKER_DASHBOARD = "selenium_devtools_dashboard"
#: The key it hands over what Run all starts to run several suites at once: a worker cannot tell that it is one of several.
_WORKER_PARALLEL = "selenium_devtools_parallel_command"

#: This process is a pytest-xdist worker that reports into the controller's dashboard.
_shares_dashboard = False


class _WorkerTraces:
    """pytest-xdist's controller tells each worker its dashboard and hears its trace paths here; pytest rejects the hooks without xdist."""

    def __init__(self) -> None:
        self.paths: List[str] = []

    def pytest_configure_node(self, node) -> None:  # noqa: ANN001
        url = devtools.dashboard_url()
        # Each worker writes its own trace, from a backend of its own.
        if url and not devtools.trace_enabled():
            node.workerinput[_WORKER_DASHBOARD] = url
            node.workerinput[_WORKER_PARALLEL] = rerun.run_options().get("parallelCommand")

    def pytest_testnodedown(self, node, error) -> None:  # noqa: ANN001, ARG002
        self.paths.extend((getattr(node, "workeroutput", None) or {}).get(_WORKER_TRACES, []))


_worker_traces = _WorkerTraces()


def _join_dashboard(config) -> None:  # noqa: ANN001
    """As a pytest-xdist worker, report where the controller does; without this each worker starts a dashboard of its own."""
    global _shares_dashboard
    url = getattr(config, "workerinput", {}).get(_WORKER_DASHBOARD)
    _shares_dashboard = bool(url)
    if url:
        address = urlsplit(url)
        os.environ.update(
            {ENV_REUSE: "1", ENV_REUSE_HOST: str(address.hostname), ENV_REUSE_PORT: str(address.port)}
        )
        os.environ[ENV_PARALLEL_COMMAND] = config.workerinput.get(_WORKER_PARALLEL) or ""


def _save_trace(config) -> None:  # noqa: ANN001
    """Writes the run's trace, or as pytest-xdist's controller, says where the workers wrote theirs."""
    if config.pluginmanager.hasplugin("dsession"):
        devtools.skip_trace()
        trace_export.announce(_worker_traces.paths)
        return
    devtools.export_trace()


def pytest_configure(config) -> None:  # noqa: ANN001
    global _enabled
    _enabled = _resolve_enabled(config)
    if _opted_in():
        if config.pluginmanager.hasplugin("xdist"):
            # The process may run pytest more than once.
            _worker_traces.paths.clear()
            config.pluginmanager.register(_worker_traces)
        _join_dashboard(config)
        _enable_assertion_pass_hook(config)
        global _rootdir
        # `rootpath` on pytest 7+, `rootdir` before it.
        root = getattr(config, "rootpath", None) or getattr(config, "rootdir", None)
        _rootdir = str(root) if root else None
        _configure_rerun(config, _rootdir)
        trace = _resolve_trace(config)
        _warn_if_trace_settings_unused(config, trace)
        capturer = devtools.enable(
            trace=trace,
            trace_policy=_resolve_trace_policy(config),
            trace_granularity=_resolve_trace_granularity(config),
            trace_resources=_resolve_trace_resources(config),
            mask_inputs=_resolve_mask_inputs(config),
            mask_selectors=_resolve_mask_selectors(config),
            secrets=_resolve_secrets(config),
            record_order=_resolve_record_order(config),
            mcp=_resolve_mcp(config),
            parallel=_resolve_parallel(config),
            watch=_resolve_watch(config),
        )
        # pytest owns the suite tree — suppress the adapter's default script suite.
        from . import instrumentation

        instrumentation.set_external_suites(True)
        url = devtools.dashboard_url()
        # A trace run opens no window, and its server ends with it, so there is no dashboard to visit.
        if capturer is not None and url and not devtools.trace_enabled():
            print(f"\n[devtools] dashboard live at {url}\n")
            if devtools.mcp_enabled():
                print("\n".join(f"[devtools] {line}" for line in devtools.backend.live_mcp_hint(url)) + "\n")


def _publish(capturer) -> None:  # noqa: ANN001
    # A worker knows only its own results: its tree would set the other workers' tests back to waiting.
    if not _shares_dashboard:
        capturer.send_suites(_registry.snapshot())


@pytest.hookimpl(trylast=True)
def pytest_collection_modifyitems(config, items) -> None:  # noqa: ANN001
    """Leave this process of a parallel Run-all its share, of what `-k` and the like selected."""
    kept = rerun.keep_share(items) if _opted_in() else items
    if len(kept) < len(items):
        mine = set(kept)
        config.hook.pytest_deselected(items=[i for i in items if i not in mine])
        items[:] = kept


def pytest_collection_finish(session) -> None:  # noqa: ANN001
    """Publish the whole tree before anything runs.

    Commands stream from the first driver command, but the suites frame used to
    wait for the first test to REPORT — so the tree stayed empty through the
    whole first test while the Actions list filled up beside it. Collection is
    the earliest point pytest knows the full shape; every item goes out pending
    and each one's state is corrected as it starts and finishes.
    """
    if not _opted_in():
        return
    items = getattr(session, "items", []) or []
    if not items:
        # A run that collected nothing has nothing to show, and `sessionfinish`
        # would still park on the dashboard window — so a mistyped path leaves
        # the terminal blocked on an empty UI. Collection is the first point
        # this is knowable; `configure` opened the window before it.
        _teardown_unused_run()
        return
    capturer = devtools.get_capturer()
    if capturer is None:
        return
    for item in items:
        file, line, name = item.location
        _registry.record(
            item.nodeid, file, name, line or 0, "pending",
            abs_file=_absolute(file),
        )
    _publish(capturer)
    # The controller collects nothing itself, so its first worker shows what is about to run, before any test starts.
    if _shares_dashboard and os.environ.get("PYTEST_XDIST_WORKER") == "gw0":
        capturer.send_suites(_registry.snapshot())
    _report_passing_assertion_support(items)


def _report_passing_assertion_support(items) -> None:  # noqa: ANN001
    """Say so when passing assertions will not be captured.

    Whether the pass hook is live is decided by what pytest COMPILED into each
    test, and the option that controls it is read while modules are rewritten —
    so a run can end up with failing rows only. That is indistinguishable from a
    test that simply asserted nothing, which is why it is stated rather than left
    to be inferred from an empty timeline.

    Read off the bytecode instead of the option: the option is what was asked
    for, the bytecode is what happened.
    """
    for item in items:
        function = getattr(item, "function", None)
        code = getattr(function, "__code__", None)
        if code is None:
            continue
        if "_call_assertion_pass" not in code.co_names:
            _log.warning(
                "passing assertions will not appear as rows — pytest loaded %s "
                "from bytecode it rewrote before this was enabled. Failing "
                "assertions are unaffected. Delete the cached bytecode and "
                "re-run: %s",
                item.nodeid,
                _bytecode_cache_hint(),
            )
        return  # one test is enough: the whole run is rewritten the same way


def _bytecode_cache_hint() -> str:
    """Where to delete rewritten bytecode, for THIS interpreter.

    Not always ``__pycache__`` beside the file: with ``sys.pycache_prefix`` set —
    which macOS's system python does by default — every rewritten module goes to
    one central tree instead, and clearing the directory next to the test does
    nothing. Naming the wrong path is worse than naming none, because the reader
    follows it, sees no change, and concludes the advice was wrong rather than
    the location.
    """
    prefix = getattr(sys, "pycache_prefix", None)
    if prefix:
        return f"rm -rf {prefix!s} (sys.pycache_prefix is set)"
    return "find . -name __pycache__ -type d -exec rm -rf {} +"


def pytest_runtest_logstart(nodeid, location) -> None:  # noqa: ANN001
    if not _opted_in():
        return
    _registry.mark_start(nodeid)
    read_value_locators.reset()
    instrumentation.reset_test_capture()
    capturer = devtools.get_capturer()
    if capturer is None:
        return
    # Every command captured from here belongs to this test. Without it the
    # exporter's `buildGroupPath` returns an empty path and the archive carries
    # no test boundaries — 22 rows and no way to tell which test failed.
    capturer.test_uid = nodeid
    # Flip this one to running so the tree shows WHICH test is executing, not
    # just that something is.
    file, line, name = location
    _registry.record(
        nodeid, file, name, line or 0, "running", abs_file=_absolute(file)
    )
    _publish(capturer)


def reported_state(report) -> Optional[str]:  # noqa: ANN001
    """The terminal state a report carries, or None when it must not change the
    test's state.

    pytest reports three phases per test, and only `call` carries an outcome in
    the ordinary case. The other two matter when they FAIL: a failed setup means
    the test never ran (pytest calls it an error) and no `call` report ever
    arrives, so acting only on `call` left it running for the rest of the
    session; a failed teardown means the body passed but its fixture teardown
    broke, which is a failure pytest reports and the tree would otherwise show
    green.

    Passing setup and teardown reports carry nothing: acting on a passing setup
    would mark a test passed before it ran, and acting on a passing teardown
    would overwrite a failed `call` with its clean teardown.
    """
    if report.when == "call":
        if report.skipped:
            return "skipped"
        return "passed" if report.passed else "failed"
    if report.when == "setup" and report.skipped:
        return "skipped"
    if report.failed:  # setup or teardown error
        return "failed"
    return None


@pytest.hookimpl(hookwrapper=True, tryfirst=True)
def pytest_runtest_makereport(item, call):  # noqa: ANN001, ANN201
    """Put what a failed phase raised on its report, which holds only text, and travels from an xdist worker."""
    outcome = yield
    if _opted_in() and call.excinfo is not None:
        report = outcome.get_result()
        if report.failed:
            setattr(report, REPORTED_ERROR, frames.serialized_error(call.excinfo.value))


def pytest_runtest_logreport(report) -> None:  # noqa: ANN001
    if not _opted_in():
        return
    capturer = devtools.get_capturer()
    if capturer is None:
        return
    state = reported_state(report)
    if state is None:
        return
    from . import instrumentation

    if report.when == "call":
        # Test over: answer what the replay holds, drain what the page refused since, then report, before the outcome.
        # shortcut: a request refused after this drain is listed under a later test or none, as core's endReplayedTest.
        network_replay.end_test()
        if network_replay.replaying():
            instrumentation.drain_pages(capturer)
        replay_report = network_replay.take_report()
        if replay_report is not None:
            capturer.send_replay_report(replay_report)
        instrumentation.settle_row_shots()
        instrumentation.settle_page_resources(capturer)
        instrumentation.capture_final_frame()
    instrumentation.drain_native_network(capturer)
    file, line, name = report.location
    _registry.note_error(report)
    _registry.record(
        report.nodeid, file, name, line or 0, state, abs_file=_absolute(file)
    )
    _publish(capturer)


def pytest_assertrepr_compare(config, op, left, right):  # noqa: ANN001, ANN201
    """Record the operands pytest just compared, and change nothing.

    Returning None leaves pytest's own failure formatting untouched — this hook
    exists to explain a comparison, and hijacking it would rewrite the terminal
    output as a side effect of capture.
    """
    if _opted_in():
        _comparisons.record(op, left, right)
    return None


def pytest_assertion_pass(item, lineno, orig, expl) -> None:  # noqa: ANN001
    """Emit a row for an assertion that HELD.

    Fires only because `_enable_assertion_pass_hook` turned the option on. The
    operands arrive separately, through `pytest_assertrepr_compare` immediately
    before this — a non-comparison assertion (`assert x`) has none, and the row
    then carries its source text and outcome alone.
    """
    if not _opted_in():
        return
    capturer = devtools.get_capturer()
    if capturer is None:
        return
    _emit_assertion(
        capturer,
        source=orig,
        comparison=_comparisons.take(),
        passed=True,
        location=_assertion_location(item, lineno),
    )


def pytest_exception_interact(node, call, report) -> None:  # noqa: ANN001
    """Emit a row for an assertion that FAILED.

    There is no per-assertion failure hook — a failing `assert` raises and the
    test ends — so the exception is the event. Restricted to AssertionError:
    every other exception is a test error that already surfaces as the test's
    own state, and turning one into an assertion row would invent an assertion
    the user never wrote.
    """
    if not _opted_in():
        return
    excinfo = getattr(call, "excinfo", None)
    if excinfo is None or not isinstance(
        getattr(excinfo, "value", None), AssertionError
    ):
        # A non-assertion failure must not walk off with buffered operands: the
        # next assertion would then report values from an unrelated comparison.
        _comparisons.clear()
        return
    capturer = devtools.get_capturer()
    if capturer is None:
        return
    location, source = _failing_assertion_site(excinfo)
    _emit_assertion(
        capturer,
        source=source,
        comparison=_comparisons.take(),
        passed=False,
        location=location,
        error=excinfo.value,
    )


def _failing_assertion_site(excinfo) -> tuple:  # noqa: ANN001
    """(``path:line``, source text) of the assert that raised, best effort.

    The pass hook is handed the original expression; a failure is not, so it is
    read back from the traceback's innermost frame. Both halves degrade to None
    independently — a row with no source text is still a row with a result.
    """
    try:
        entry = excinfo.traceback[-1]
        path = str(getattr(entry, "path", "") or "")
        lineno = getattr(entry, "lineno", None)
        location = f"{path}:{lineno + 1}" if path and lineno is not None else None
        statement = str(getattr(entry, "statement", "") or "").strip()
        source = statement.removeprefix("assert ").strip() or None
        return location, source
    except Exception as exc:  # noqa: BLE001 — capture must never break the test
        _log.debug("could not locate the failing assertion: %s", exc)
        return None, None


def _assertion_location(item, lineno) -> Optional[str]:  # noqa: ANN001
    """`path:line` for the assertion, so the row links to the source.

    Built from the item rather than the stack: by the time a hook runs, the
    user's frame is gone, and `utils.call_source` would resolve to pytest's own
    internals.
    """
    path = getattr(item, "path", None) or getattr(item, "fspath", None)
    if path is None:
        return None
    return f"{path}:{lineno}"


def _emit_assertion(
    capturer,  # noqa: ANN001
    *,
    source: Optional[str],
    comparison: Optional[tuple],
    passed: bool,
    location: Optional[str],
    error: Optional[BaseException] = None,
) -> None:
    op, left, right = comparison if comparison else (None, None, None)
    now = now_ms()
    capturer.capture_command(
        command=assertions.assert_command(op),
        args=[source] if source else [],
        result=assertions.collapsed_result(
            passed=passed, op=op, left=left, right=right
        ),
        error=error,
        start_time=now,
        call_source=location,
        selector=assertions.comparison_target(comparison),
    )


def pytest_sessionfinish(session, exitstatus) -> None:  # noqa: ANN001
    if not _opted_in():
        return
    capturer = devtools.get_capturer()
    if capturer is not None:
        _publish(capturer)
    # Before the window wait: the archive belongs to the RUN, and everything
    # below this line is about the user's session with the dashboard. Blocking
    # it behind a window close would mean CI — which opens none — only ever got
    # the artifact during process teardown.
    if devtools.trace_enabled():
        print()  # ends pytest's progress line, or the trace's path would follow its dots
    _save_trace(session.config)
    # Keep the dashboard open for inspection after the run — exit when the user
    # closes the window (clientDisconnected). Only when we actually opened a
    # window; CI (DEVTOOLS_OPEN=0) tears down immediately.
    from . import lifecycle

    if lifecycle.dashboard_window_open():
        print(
            "\n[devtools] dashboard is live — close the window to finish "
            "(Ctrl-C also works).\n"
        )
        lifecycle.wait_for_shutdown()
    devtools.disable()
    # After it, since it writes the trace that a first try could not.
    if hasattr(session.config, "workeroutput"):
        session.config.workeroutput[_WORKER_TRACES] = list(trace_export.saved_paths)
