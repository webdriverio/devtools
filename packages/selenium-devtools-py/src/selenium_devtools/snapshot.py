"""DOM snapshot capture — the Python analogue of core's page-side trace path.

The dashboard's center "browser preview" panel replays the page by applying a
stream of DOM mutations captured in the browser. Those mutations come from the
``packages/script`` runtime (``window.wdioTraceCollector``): we inject it once,
then periodically read the buffered ``getTraceData()`` back and forward the
``mutations`` array via ``capturer.send_mutations``.

Mirrors ``core/script-loader.ts`` (``loadInjectableScript``) and
``selenium-devtools/session.ts`` (``injectScript`` / ``captureTrace``). The
probe, injection and drain are shared's page scripts, which the backend serves
(`page_scripts`), so they are the strings the JS adapters run. The drain is the
forced-anchor one: a collector's own initial anchor is scheduled after
``waitForBody``, so a drain right after a navigation would otherwise read an
empty buffer and the destination's DOM would die with the page.

The script-path resolution and ``execute_script`` calls are injectable so the
pure logic (path resolution, IIFE wrapping, payload normalization) unit-tests
without selenium or a real browser. Everything is defensive: an injection or
readback failure is a logged no-op — capture never breaks the user's test.
"""

from __future__ import annotations

import logging
import os
from typing import Any, Callable, Dict, List, NamedTuple, Optional

from . import network_replay, page_resources
from .order_recording import order_events_of, with_order_recording
from .drain_rounds import drain_held
from .collector_source import fetch_collector_source
from .input_masking import capture_mask_prelude
from .constants import LOGGER_NAME
from .device import driver_is_native_app
from .types import PageScriptsResponse

#: A ``driver.execute_script(script, *args)`` shaped callable — injectable so
#: tests drive injection/readback without a real driver.
ExecuteFn = Callable[..., Any]

#: Distinguishes "the read itself failed" from "the collector is absent here",
#: which the page returns as a plain null and which is the recovery signal.
_UNREADABLE = object()

#: Session-lost signatures — expected during teardown, so silenced rather than
#: logged (matches the JS adapter's error filter).
_QUIET_ERRORS = ("ECONNREFUSED", "no such session", "invalid session id")


_log = logging.getLogger(f"{LOGGER_NAME}.snapshot")


def _warn(message: str) -> None:
    _log.warning(message)


def _is_quiet_error(exc: BaseException) -> bool:
    text = str(exc)
    return any(marker in text for marker in _QUIET_ERRORS)


def resolve_script_path() -> Optional[str]:
    """Locate ``packages/script/dist/script.js`` in the monorepo, or None.

    There's no cross-ecosystem resolver from Python, so walk up from this file
    to the repo root and look for the built browser runtime. Returns None when
    it isn't built yet — injection then becomes a no-op rather than an error.
    """
    here = os.path.dirname(os.path.abspath(__file__))
    directory = here
    while True:
        candidate = os.path.join(directory, "packages", "script", "dist", "script.js")
        if os.path.isfile(candidate):
            return candidate
        parent = os.path.dirname(directory)
        if parent == directory:
            return None
        directory = parent


def wrap_injectable(script_content: str) -> str:
    """Wrap the raw script body in an async IIFE so its top-level ``await``
    works inside a plain ``<script>`` element — mirrors core's
    ``loadInjectableScript``."""
    return f"(async function() {{ {script_content} }})()"


def collector_source_text(
    path: Optional[str] = None,
    *,
    backend: Optional[tuple] = None,
) -> Optional[str]:
    """The collector's RAW source behind the run's mask policy, or None if it cannot be obtained.

    Raw rather than wrapped, because the two ways of installing it need
    different envelopes: a ``<script>`` body needs the async IIFE
    (`wrap_injectable`), while a BiDi preload script is itself a function
    declaration and takes the source in its body.

    ``backend`` is the ``(host, port)`` of the connected backend, which serves
    the collector out of the package it depends on — the only route that works
    for an installed wheel, since `packages/script/dist/script.js` exists solely
    in a monorepo checkout. An explicit ``path`` wins so tests can avoid both,
    and the filesystem walk remains the fallback for a checkout running against
    a backend older than the route.
    """
    if path is None and backend is not None:
        source = fetch_collector_source(*backend)
        if source is not None:
            return capture_mask_prelude() + with_order_recording(source)
    resolved = path or resolve_script_path()
    if not resolved:
        _warn(
            "collector unavailable from the backend and not found on disk — "
            "DOM replay is disabled for this run"
        )
        return None
    try:
        with open(resolved, "r", encoding="utf-8") as handle:
            return capture_mask_prelude() + with_order_recording(handle.read())
    except OSError as exc:
        _warn(f"could not read injected script ({resolved}): {exc}")
        return None


def load_injectable_script(
    path: Optional[str] = None,
    *,
    backend: Optional[tuple] = None,
) -> Optional[str]:
    """The IIFE-wrapped collector source for the ``<script>`` path, or None."""
    source = collector_source_text(path, backend=backend)
    return None if source is None else wrap_injectable(source)


def normalize_mutations(trace_data: Any) -> List[Any]:
    """Extract the ``mutations`` list from a ``getTraceData()`` payload.

    The page-side collector returns ``{errors, mutations, consoleLogs,
    networkRequests, traceLogs, metadata}``; the snapshot panel only needs
    ``mutations``. Anything else (None, missing key, non-list) normalizes to an
    empty list so callers never have to guard.
    """
    if not isinstance(trace_data, dict):
        return []
    mutations = trace_data.get("mutations")
    return mutations if isinstance(mutations, list) else []


def normalize_console_logs(trace_data: Any) -> List[Dict[str, Any]]:
    """The ``consoleLogs`` rows of a ``getTraceData()`` payload: the page's patched ``console`` calls, as the collector built them."""
    logs = trace_data.get("consoleLogs") if isinstance(trace_data, dict) else None
    return [entry for entry in logs if isinstance(entry, dict)] if isinstance(logs, list) else []


def normalize_network_requests(trace_data: Any) -> List[Dict[str, Any]]:
    """Extract the ``networkRequests`` list from a ``getTraceData()`` payload.

    The collector's patched ``fetch``/``XMLHttpRequest`` calls plus the
    document's own Resource Timing entries: every network source a session
    without BiDi has, which is every Safari and every Appium session. Entries
    are forwarded as the collector built them (the same shape the JS adapters
    send), so only the list and its dict rows are checked here.
    """
    if not isinstance(trace_data, dict):
        return []
    requests = trace_data.get("networkRequests")
    if not isinstance(requests, list):
        return []
    return [entry for entry in requests if isinstance(entry, dict)]


class TracePayload(NamedTuple):
    """One drain of the page-side collector, split into what each consumer
    forwards."""

    mutations: List[Any]
    network_requests: List[Dict[str, Any]]
    page_resources: List[Dict[str, Any]] = []
    resource_re_reads: List[Dict[str, Any]] = []
    order_events: List[Dict[str, Any]] = []
    console_logs: List[Dict[str, Any]] = []


class SnapshotCapturer:
    """Injects the page-side collector and pulls buffered DOM mutations.

    ``execute_fn`` is injectable (defaults to ``driver.execute_script``) so the
    injection/readback wrappers test without a real browser. State is minimal:
    a one-shot "already injected" flag mirroring the JS adapter.
    """

    def __init__(
        self,
        execute_fn: ExecuteFn,
        scripts: PageScriptsResponse,
        *,
        script_path: Optional[str] = None,
        backend: Optional[tuple] = None,
        preloaded: bool = False,
    ) -> None:
        self._execute = execute_fn
        self._scripts = scripts
        self._script_path = script_path
        self._backend = backend
        # A document-start preload already installed the collector in every
        # document of this session, so there is nothing to inject — but the
        # capturer is still what DRAINS the buffer, so it is still needed.
        self._preloaded = preloaded
        self._injected = preloaded

    @property
    def injected(self) -> bool:
        return self._injected

    def inject(self) -> bool:
        """Ensure ``window.wdioTraceCollector`` is present on the CURRENT page.

        Navigation wipes the injected collector, so we probe the live page each
        call and re-install if it's gone (matching the JS adapter, which injects
        per navigation) rather than trusting a one-time flag. Failures are logged
        no-ops. A no-op when a document-start preload is registered: the
        collector is present in every document before any of its script runs,
        which is the whole point of the preload. A document where the preload
        nonetheless did not take is recovered by `pull_trace`, whose own null
        is the only signal that says so."""
        if self._preloaded:
            return True
        try:
            if self._execute(self._scripts["collectorReady"]) is True:
                self._injected = True
                return True
        except BaseException as exc:  # noqa: BLE001 — probe failure → try install
            if not _is_quiet_error(exc):
                _warn(f"readiness probe failed: {exc}")
        self._injected = self._install_now()
        if not self._injected:
            _warn("collector not detected immediately after injection")
        return self._injected

    def _install_now(self) -> bool:
        """Install the collector into the CURRENT document via ``<script>``.
        Used both by `inject` and by the drain's recovery, which already knows
        the collector is absent and so skips the readiness probe."""
        wrapped = load_injectable_script(self._script_path, backend=self._backend)
        if wrapped is None:
            return False
        try:
            # The appended script runs synchronously, so this usually answers ready.
            ready = self._execute(self._scripts["collectorInject"], wrapped) is True or (
                self._execute(self._scripts["collectorReady"]) is True
            )
        except BaseException as exc:  # noqa: BLE001 — capture must never break the test
            if not _is_quiet_error(exc):
                _warn(f"injection failed: {exc}")
            return False
        self._injected = ready
        return self._injected

    def _drain(self) -> Any:
        """Anchor this document and take its trace payload. None when the
        collector is absent from the document, `_UNREADABLE` when the eval
        itself failed."""
        try:
            script, args = page_resources.drain_call(self._scripts)
            return self._execute(script, *args)
        except BaseException as exc:  # noqa: BLE001
            if not _is_quiet_error(exc):
                _warn(f"trace read failed: {exc}")
            return _UNREADABLE

    def pull_trace(self) -> TracePayload:
        """Anchor the current document and drain the buffered trace payload
        (``getTraceData()`` resets the page-side buffer). Returns empty lists
        on any failure or when nothing's buffered.

        A null payload means the collector is not in THIS document, and that is
        the only signal which says so — a preload can still miss one (its script
        can throw, or a document can predate registration), and with the preload
        registered nothing else probes. Recovered once here, mirroring core's
        `drainCollectorWithRecovery`, which costs nothing on the happy path
        because the drain happens either way.

        The retry after a recovery is the case the forced anchor exists for: a
        collector installed a moment ago has not run its own async anchor yet,
        so an unanchored read would return an empty buffer and the document
        would never be anchored at all."""
        data = self._drain()
        if data is _UNREADABLE:
            return TracePayload([], [])
        if data is None and self._install_now():
            data = self._drain()
            if data is _UNREADABLE:
                return TracePayload([], [])
        data = drain_held(data, self._drain)
        # In a replay: the fetch and XHR requests the page's guard refused, for the run's end-of-run note.
        network_replay.note_blocked(data.get("replayBlocked") if isinstance(data, dict) else None)
        resources, re_reads = page_resources.take(data)
        return TracePayload(
            normalize_mutations(data),
            normalize_network_requests(data),
            resources,
            re_reads,
            order_events_of(data),
            normalize_console_logs(data),
        )


def start_snapshot_capture(
    driver: Any,
    scripts: Optional[PageScriptsResponse],
    *,
    script_path: Optional[str] = None,
    execute_fn: Optional[ExecuteFn] = None,
    backend: Optional[tuple] = None,
    preloaded: bool = False,
) -> Optional[SnapshotCapturer]:
    """Build a ``SnapshotCapturer`` and attempt the first injection. Returns the
    capturer, including when that injection fails so a later command can retry
    it. None when the driver cannot run scripts at all, or when the page scripts
    could not be fetched (`page_scripts.fetch` has already said so). Never
    raises.

    ``execute_fn`` overrides ``driver.execute_script`` — the adapter passes a
    capture-bypassing variant so injection/readback don't appear as commands."""
    # A native app has no document to collect from, and the caller already
    # treats None as "there is nothing to drain" — so the injection, its
    # readiness probe and every later drain are skipped at the one place that
    # decides whether DOM capture exists for this session.
    if driver_is_native_app(driver) or scripts is None:
        return None
    run = execute_fn or getattr(driver, "execute_script", None)
    if not callable(run):
        _warn("driver has no execute_script — snapshot capture skipped")
        return None
    capturer = SnapshotCapturer(
        run, scripts, script_path=script_path, backend=backend, preloaded=preloaded
    )
    # The capturer is returned even when this first injection fails. It used to
    # return None, which made the failure terminal: the caller stores None, its
    # post-command refresh skips a missing capturer, and `inject()` is never
    # called again — so a collector fetch that failed once could never be
    # retried, and the page's own navigations could never re-install it either.
    capturer.inject()
    return capturer
