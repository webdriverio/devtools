"""Answers a replayed rerun's requests from a preserved run's recorded responses; mirrors core/src/network-replay.ts."""

from __future__ import annotations

import json
import logging
import os
import threading
import urllib.request
import weakref
from typing import Any, Callable, Dict, List, Mapping, Optional, Tuple
from urllib.parse import quote

from ._contract import (
    BASELINE_RESPONSES_PATH,
    BASELINE_RESPONSES_TIMEOUT_S,
    ENV_REPLAY_FROM,
    ENV_REUSE_HOST,
    ENV_REUSE_PORT,
    ORDER_REPLAY_EXPRESSION,
)
from ._wire_types import ReplayReport
from .capture_calls import BIDI_SETUP_TIMEOUT_S, call_with_timeout
from .constants import LOGGER_NAME
from .ordered_replay import (
    HeldRequest,
    OrderedReplay,
    is_order_replay_result,
    replays_in_order,
)
from .replay_blocked import BlockedRequests
from .replay_bidi import (  # noqa: F401, the module's public names, as core's network-replay re-exports them
    add_intercept_params,
    blocked_request_of,
    provide_response_params,
)
from .replay_guard import (  # noqa: F401, replay_guard_of and replay_guard_preload are public names here too
    replay_blocked_note,
    replay_guard_of,
    replay_guard_preload,
    replay_request_label,
)
from .replay_responder import ReplayResponder  # noqa: F401, re-exported as core's network-replay does

_log = logging.getLogger(LOGGER_NAME)

# encodeURIComponent's unescaped set, which quote() would otherwise escape.
_URI_COMPONENT_SAFE = "!*'()"


def responses_path(test_uid: str) -> str:
    """`BASELINE_API.responses` for one preserved test, encoded as `baselineResponsesPath` does."""
    return BASELINE_RESPONSES_PATH.replace(":testUid", quote(test_uid, safe=_URI_COMPONENT_SAFE))


# ChromeDriver and EdgeDriver run a BiDi command only once a running classic one returns, and a click that loads a page waits for it.
_CHROME_DRIVER_BROWSERS = {"chrome", "chromium", "chrome-headless-shell", "msedge", "microsoftedge", "microsoft edge"}


def replays_page_loads(capabilities: Any) -> bool:
    """Whether a replayed rerun may hold this session's page loads over BiDi: never under ChromeDriver or EdgeDriver,
    where ``PageLoadIntercept`` holds them."""
    name = capabilities.get("browserName") if isinstance(capabilities, dict) else None
    return str(name or "").lower() not in _CHROME_DRIVER_BROWSERS


def fetch_replay_recording(
    env: Mapping[str, str] = os.environ,
    opener: Callable[..., Any] = urllib.request.urlopen,
) -> Optional[Dict[str, Any]]:
    """The preserved run's recording when this process is a replayed rerun: its ``responses``, and the ``order`` to
    release them in when it recorded one a replay can follow. None otherwise or when unreachable; mirrors core
    ``fetchReplayRecording``."""
    test_uid, host, port = env.get(ENV_REPLAY_FROM), env.get(ENV_REUSE_HOST), env.get(ENV_REUSE_PORT)
    if not (test_uid and host and port):
        return None
    try:
        url = f"http://{host}:{port}{responses_path(test_uid)}"
        with opener(url, timeout=BASELINE_RESPONSES_TIMEOUT_S) as res:
            body = json.loads(res.read().decode("utf-8"))
    except Exception as exc:  # noqa: BLE001, replay is best-effort; the run goes to the server
        _log.warning("replay: could not read the recorded responses (%s); requests go to the server", exc)
        return None
    responses = body.get("responses") if isinstance(body, dict) else None
    if not isinstance(responses, list):
        _log.warning("replay: the backend has no recorded responses; requests go to the server")
        return None
    recording: Dict[str, Any] = {"responses": responses}
    requests = body.get("requests")
    if isinstance(requests, list):
        recording["requests"] = requests
    order = body.get("order")
    if isinstance(order, dict) and replays_in_order(order.get("events"), order.get("commands")):
        recording["order"] = order
    return recording


def _execute(network: Any, method: str, params: Dict[str, Any]) -> Any:
    # selenium has no public way to send one BiDi command; its generated modules send through the same pair.
    from selenium.webdriver.common.bidi.common import command_builder

    return network._conn.execute(command_builder(method, params))


def _is_redirect(response: Dict[str, Any]) -> bool:
    return 300 <= response["status"] < 400 and any(name.lower() == "location" for name in response["headers"])


def _send(replay: Dict[str, Any], blocked: Dict[str, Any], response: Optional[Dict[str, Any]]) -> None:
    network = replay["network"]
    if response is not None and blocked.get("navigation") and replay.get("pages") is None and _is_redirect(response):
        # Over BiDi, Firefox leaves the page loading rather than follow it.
        replay["responder"].reached_server(
            blocked["method"], blocked["url"], "this browser follows no recorded redirect"
        )
        response = None
    try:
        if response is not None:
            # Noted before the answer is sent: the hop's closing event, handled on a thread of its own, can only follow it.
            replay["answered"].add(blocked["rowId"])
            try:
                if replay.get("pages") is not None:
                    replay["pages"].provide_response(blocked["request"], response)
                else:
                    _execute(network, "network.provideResponse", provide_response_params(blocked["request"], response))
                return
            except Exception as exc:  # noqa: BLE001 — a held request must be released, so it goes to the server
                replay["answered"].discard(blocked["rowId"])
                replay["responder"].reached_server(
                    blocked["method"], blocked["url"], "the browser refused its recorded response"
                )
                _log.warning("replay: %s %s was not answered (%s)", blocked["method"], blocked["url"], exc)
        if replay.get("pages") is not None:
            replay["pages"].continue_request(blocked["request"])
        else:
            _execute(network, "network.continueRequest", {"request": blocked["request"]})
    except Exception as exc:  # noqa: BLE001 — a request the browser no longer holds needs nothing more
        _log.warning("replay: %s %s was not answered (%s)", blocked["method"], blocked["url"], exc)


def _fail(replay: Dict[str, Any], blocked: Dict[str, Any]) -> None:
    """Fails a held request, as the recorded run's request failed."""
    try:
        if replay.get("pages") is not None:
            replay["pages"].fail_request(blocked["request"])
        else:
            _execute(replay["network"], "network.failRequest", {"request": blocked["request"]})
    except Exception as exc:  # noqa: BLE001, a request the browser no longer holds needs nothing more
        _log.warning("replay: %s %s was not failed (%s)", blocked["method"], blocked["url"], exc)


def _held_or_now(
    replay: Dict[str, Any], blocked: Dict[str, Any], match: Dict[str, Any]
) -> Optional[Callable[[], None]]:
    """Under ``replay['lock']``, beside picking its recorded call: in an ordered replay, queues a request the recording
    ordered for its turn, so the queue keeps the order the requests started in, as their responses were numbered; a
    call the recording does not have is failed and noted, unless it loads a page. Returns what answers it now, for the
    caller to run outside the lock (no browser call is made under it), or None once it waits for its turn."""
    if match["kind"] == "unrecorded" and not blocked.get("navigation"):
        note_blocked([replay_request_label(blocked["method"], blocked["url"])])
        return lambda: _fail(replay, blocked)
    if match["kind"] == "unrecorded":
        replay["responder"].reached_server(blocked["method"], blocked["url"])
    if match.get("unanswered"):
        # The recorded run never got an answer to it, so it stays open, as it did then, until the run stops.
        with _process.lock:
            _process.open.append(lambda: _fail(replay, blocked))
        return None
    response = match.get("response")
    # The scheduler knows each call by the recorded URL it stands for, as the recording numbered it.
    url = match.get("url") or blocked["url"]
    ordered: Optional[OrderedReplay] = replay.get("ordered")
    answer = lambda: _fail(replay, blocked) if match.get("failed") else _send(replay, blocked, response)  # noqa: E731
    if ordered is None or blocked.get("navigation") or not ordered.claims(blocked["method"], url):
        return answer
    held = HeldRequest(blocked["method"], url, answer, lambda: _fail(replay, blocked))
    return None if ordered.enqueue(held) else answer


class _DriverOrderPage:
    """The page calls an ordered replay makes, through one driver: steps as page scripts, preloads over BiDi. The driver
    is held weakly, as the capture's own page scripts hold it, so a driver that quit is not kept for the replay."""

    def __init__(self, driver: Any, run_script: Callable[..., Any]) -> None:
        try:
            self._driver: Callable[[], Any] = weakref.ref(driver)
        except TypeError:  # not weak-referenceable; the closure holds it directly
            self._driver = lambda: driver
        self._run_script = run_script

    def step(self, step: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        # The page is untrusted, so its answer is checked rather than trusted.
        result = self._run_script(ORDER_REPLAY_EXPRESSION, step)
        return result if is_order_replay_result(result) else None

    def add_preload_script(self, function_declaration: str) -> Any:
        driver = self._driver()
        if driver is None:
            raise RuntimeError("the driver has gone")

        def unpin_late(pinned: Optional[Tuple[Any]]) -> None:
            if pinned is not None:
                driver.script.unpin(pinned[0])

        # Boxed, so a pin that answers None still reads as registered; bounded like the collector's own preload.
        pinned = call_with_timeout(
            driver,
            lambda _cancelled: (driver.script.pin(function_declaration),),
            BIDI_SETUP_TIMEOUT_S,
            None,
            "ordered replay preload",
            undo=unpin_late,
        )
        if pinned is None:
            raise RuntimeError("the preload was not registered in time")
        return pinned[0]

    def remove_preload_script(self, script_id: Any) -> None:
        driver = self._driver()
        if driver is not None:
            call_with_timeout(
                driver,
                lambda _cancelled: driver.script.unpin(script_id),
                BIDI_SETUP_TIMEOUT_S,
                None,
                "ordered replay preload removal",
            )


class _ProcessReplay:
    """One responder per process, since the backend numbers a suite's calls across tests whichever driver made them."""

    def __init__(self) -> None:
        self._fetched = False
        self._recording: Optional[Dict[str, Any]] = None
        self._responder: Optional[ReplayResponder] = None
        self.ordered: Optional[OrderedReplay] = None
        # A test can start before any driver exists (a fixture builds it), so the start is kept for the responder.
        self.test_started = False
        # Two threads may each start a driver: the recording is fetched, and the responder and replay made, once.
        self.lock = threading.RLock()
        # The pages' guard preloads, removed at the run's end.
        self.guards: List[Tuple[_DriverOrderPage, Any]] = []
        # The requests the replay kept from the server: refused in the page, or failed at the intercept (METHOD url).
        self.blocked = BlockedRequests()
        # Calls left open as the recorded run left them, failed when the run stops so none outlives it in a kept
        # session; not at a test's end, where the page's retry would count as blocked. As core ``NetworkReplaySession``.
        self.open: List[Callable[[], None]] = []
        self.pages: List[Any] = []

    def recording(self) -> Optional[Dict[str, Any]]:
        with self.lock:
            if not self._fetched:
                self._fetched = True
                self._recording = fetch_replay_recording()
            return self._recording

    def responder(self) -> Optional[ReplayResponder]:
        with self.lock:
            recording = self.recording()
            if self._responder is None and recording is not None:
                self._responder = ReplayResponder(recording["responses"], recording.get("requests"))
                if self.test_started:
                    self._responder.start_test()
            return self._responder

    def existing_responder(self) -> Optional[ReplayResponder]:
        """The responder, when a session of this replayed rerun made one; never fetches the recording."""
        with self.lock:
            return self._responder

    def start_test(self) -> None:
        self.test_started = True
        if self._responder is not None:
            self._responder.start_test()


_process = _ProcessReplay()


def prepare_pages(driver: Any, run_script: Callable[..., Any]) -> Optional[OrderedReplay]:
    """In a replayed rerun: guards this session's pages against requests the recording does not have and, when it
    recorded its order, switches them to replay mode, so ``arm`` holds the requests the recording answered until their
    turn. Before the collector's preload, so the replay's run ahead of it; a no-op outside a replay. Mirrors core
    ``NetworkReplaySession.preparePages``."""
    recording = _process.recording()
    if not recording:
        return None
    _guard(driver, run_script, recording)
    order = recording.get("order")
    if not order:
        return None
    with _process.lock:
        ordered = _process.ordered
        if ordered is None:
            ordered = _process.ordered = OrderedReplay(order)
            _log.info(
                "ordered replay: following %d recorded event(s) and %d placed command(s)",
                len(order.get("events") or []),
                len(order.get("commands") or []),
            )
        if ordered.arm_page(_DriverOrderPage(driver, run_script), driver):
            return ordered
        # Never armed, so nothing is held yet: its requests are answered at once.
        if not ordered.armed:
            _process.ordered = None
        return None


def _guard(driver: Any, run_script: Callable[..., Any], recording: Dict[str, Any]) -> None:
    """Tells this session's pages which requests the recording made, so the page refuses any other fetch or XHR before
    it leaves (a ChromeDriver session cannot hold every request at the intercept to decide). Mirrors core
    ``ReplayPageGuards.add``; a preload that registers after its ceiling is removed by ``add_preload_script``."""
    page = _DriverOrderPage(driver, run_script)
    try:
        script_id = page.add_preload_script(replay_guard_preload(replay_guard_of(recording)))
    except Exception as exc:  # noqa: BLE001, the run still replays; the page just cannot refuse requests
        _log.warning("replay: the page cannot refuse requests the recording does not have (%s); they reach the server", exc)
        return
    with _process.lock:
        _process.guards.append((page, script_id))


def note_blocked(requests: Any) -> None:
    """Notes requests the replay kept from the server, as a drain (``replayBlocked``) or the intercept reports them."""
    _process.blocked.note(requests)


def blocked_requests() -> List[str]:
    """The requests this run's replay kept from the server so far."""
    return _process.blocked.all()


def ordered_replay() -> Optional[OrderedReplay]:
    """The process's ordered replay, when one is running."""
    return _process.ordered


def forget_driver(driver: Any) -> None:
    """A driver quit: an ordered replay that followed it follows the next session to take its preload."""
    if _process.ordered is not None:
        _process.ordered.forget(driver)


def end_test(driver: Any = None) -> None:
    """At a test's end: whatever the ordered replay still holds is answered, so nothing waits on a turn that will not
    come. With ``driver`` (it is quitting), only when the replay follows that driver: closing another browser must not
    release the followed one's requests before their turns."""
    ordered = _process.ordered
    if ordered is not None and (driver is None or ordered.follows(driver)):
        ordered.release_held()


def not_intercepting(why: str) -> None:
    """In a replayed rerun, a session that cannot intercept (no WebDriver BiDi): its requests reach the server, and
    every report says why. Nothing outside a replay."""
    responder = _process.responder()
    if responder is not None:
        responder.not_intercepting(why)


def replaying() -> bool:
    """Whether this run replays a preserved run: a session made its responder. Mirrors core ``isReplaying``."""
    return _process.existing_responder() is not None


def take_report() -> Optional[ReplayReport]:
    """At a replayed test's end: how far it followed its recording (``ReplayReport``), for the dashboard; None outside a
    replay. Mirrors core ``NetworkReplaySession.takeReport``. The Python scheduler compares no pages: ``checked`` is
    False."""
    responder = _process.existing_responder()
    if responder is None:
        return None
    report = responder.take_counts()
    if _process.ordered is not None:
        report["ordered"] = _process.ordered.take_report()
    report.update(_process.blocked.take())
    return report


def stop() -> None:
    """At the run's end: the ordered replay reports what it released and removes its preloads, the calls left open are
    failed, the guards' preloads go, and what the replay blocked is noted."""
    with _process.lock:
        ordered, _process.ordered = _process.ordered, None
        guards, _process.guards = _process.guards, []
        blocked = _process.blocked.all()
        open_calls, _process.open = _process.open, []
        pages, _process.pages = _process.pages, []
    if ordered is not None:
        ordered.stop()
    for release in open_calls:
        release()
    for intercept in pages:
        intercept.close()
    for page, script_id in guards:
        try:
            page.remove_preload_script(script_id)
        except Exception as exc:  # noqa: BLE001, a session that has gone needs nothing more
            _log.info("replay: guard preload %s not removed (%s)", script_id, exc)
    if blocked:
        _log.info("%s", replay_blocked_note(blocked))


def intercept_params(responder: ReplayResponder, urls: List[str], page_loads: bool) -> Dict[str, Any]:
    """Holds each URL by its path; a page load is held whole, and in a session that holds none a path it shares is too,
    so no page load is held there. Mirrors core ``interceptParams``."""
    return add_intercept_params(
        urls,
        lambda url: responder.is_page_load(url) or (not page_loads and responder.shares_path_with_page_load(url)),
    )


def _release(network: Any, blocked: Dict[str, Any]) -> None:
    try:
        _execute(network, "network.continueRequest", {"request": blocked["request"]})
    except Exception as exc:  # noqa: BLE001 — a request the browser no longer holds needs nothing more
        _log.warning("replay: %s %s was not released (%s)", blocked["method"], blocked["url"], exc)


def _arm_page_loads(driver: Any, replay: Dict[str, Any]) -> int:
    """Answers a Chrome or Edge session's page loads from the recording, over the browser's DevTools address; how many
    it holds. Mirrors core ``armPageLoads``."""
    from .page_load_intercept import PageLoadIntercept  # imports bidi, which imports this module

    responder: ReplayResponder = replay["responder"]
    urls = responder.page_loads()
    if not urls:
        return 0
    # Its rows are marked with the session's others; only what sends its answers differs.
    held: Dict[str, Any] = {**replay, "pages": None}
    ready = threading.Event()

    def on_page_load(blocked: Dict[str, Any]) -> None:
        # A page load can be held before the constructor returns what answers it.
        ready.wait(BIDI_SETUP_TIMEOUT_S)
        if held["pages"] is None:
            return  # Its connection was closed, which let this page load through.
        with replay["lock"]:
            answer = _held_or_now(held, blocked, responder.match(blocked["method"], blocked["url"], bool(blocked.get("navigation"))))
        if answer is not None:
            answer()

    try:
        held["pages"] = PageLoadIntercept(driver, urls, on_page_load)
    except Exception as exc:  # noqa: BLE001, replay is best-effort; the run goes to the server
        responder.not_intercepting(f"its page loads were not held: {exc}")
        _log.warning("replay: page loads go to the server: %s", exc)
        return 0
    finally:
        ready.set()
    with _process.lock:
        _process.pages.append(held["pages"])
    _log.info("replay: holding %d recorded page load(s)", len(urls))
    return len(urls)


def arm(driver: Any, stats: Dict[str, Any], test_running: bool, ordered: Optional[OrderedReplay] = None) -> bool:
    """In a replayed rerun, intercept the recorded URLs on this driver; the BiDi request handler answers them. With
    ``ordered`` (this driver's session took the ordered replay's preload), the recording's answers wait for their turn."""
    responder = _process.responder()
    if responder is None:
        return False
    if test_running:
        responder.start_test()
    page_loads = replays_page_loads(getattr(driver, "caps", None))
    # In an ordered replay every URL its order answered or failed is held too: a failed request has no response to serve.
    ordered_urls = [url for url in (ordered.urls() if ordered else []) if page_loads or not responder.is_page_load(url)]
    urls = list(dict.fromkeys([*responder.urls(page_loads), *ordered_urls]))
    network = driver.network
    # Set before the intercept exists, so a request held before its id is known waits in `early`.
    replay: Dict[str, Any] = {
        "responder": responder,
        "network": network,
        "intercept": None,
        "abandoned": None,
        "early": [],
        "lock": threading.Lock(),
        # The rows (network_row_id) of the hops answered from the recording, marked replayed when they close.
        "answered": set(),
        "ordered": ordered,
    }
    stats["replay"] = replay
    pages = 0 if page_loads else _arm_page_loads(driver, replay)
    if not urls:
        if not pages:
            del stats["replay"]
            _log.info("replay: the preserved run recorded no responses to serve")
        return bool(pages)

    def abandon_late(result: Any) -> None:
        """An intercept that lands after the ceiling is removed, and what it already holds is let through."""
        late = (result or {}).get("intercept")
        if not late:
            return
        with replay["lock"]:
            replay["abandoned"] = late
            early, replay["early"] = replay["early"], []
        for blocked in early:
            if late in blocked["intercepts"]:
                _release(network, blocked)
        try:
            _execute(network, "network.removeIntercept", {"intercept": late})
        except Exception as exc:  # noqa: BLE001 — the run already goes to the server
            _log.warning("replay: could not remove a late intercept (%s)", exc)

    try:
        result = call_with_timeout(
            driver,
            lambda _cancelled: _execute(network, "network.addIntercept", intercept_params(responder, urls, page_loads)),
            BIDI_SETUP_TIMEOUT_S,
            None,
            "network.addIntercept",
            undo=abandon_late,
        )
    except Exception as exc:  # noqa: BLE001, replay is best-effort; the run goes to the server
        _log.warning("replay: could not intercept requests (%s); requests go to the server", exc)
        result = None
    intercept = (result or {}).get("intercept")
    if not intercept:
        responder.not_intercepting("the browser did not set up the intercept")
        _log.warning("replay: network.addIntercept gave no intercept id; requests go to the server")
        return False
    # Numbered under the lock, so a request arriving now cannot take a buffered earlier one's response.
    with replay["lock"]:
        replay["intercept"] = intercept
        now = [
            _held_or_now(replay, blocked, responder.match(blocked["method"], blocked["url"], bool(blocked.get("navigation"))))
            for blocked in replay["early"]
            if intercept in blocked["intercepts"]
        ]
        replay["early"] = []
    for answer in now:
        if answer is not None:
            answer()
    _log.info("replay: serving %d recorded URL(s) from the preserved run", len(urls))
    return True


def replayed(stats: Optional[Dict[str, Any]], row_id: str) -> bool:
    """Whether this session's rerun answered the hop with this row id from the recording; mirrors core ``ReplayedRequests``."""
    replay = (stats or {}).get("replay")
    return bool(replay) and row_id in replay["answered"]


def start_test() -> None:
    """A test started; the run's one responder counts from here, or from when it is armed."""
    _process.start_test()


def handle_request_sent(stats: Optional[Dict[str, Any]], params: Any) -> None:
    """Answers a request held by this rerun's intercept, from the recording or by letting it through."""
    replay = (stats or {}).get("replay")
    blocked = blocked_request_of(params) if replay else None
    if not blocked:
        return
    with replay["lock"]:
        intercept, abandoned = replay["intercept"], replay["abandoned"]
        if intercept is None and abandoned is None:
            replay["early"].append(blocked)
            return
        ours = bool(intercept) and intercept in blocked["intercepts"]
        answer = (
            _held_or_now(replay, blocked, replay["responder"].match(blocked["method"], blocked["url"], bool(blocked.get("navigation"))))
            if ours
            else None
        )
    if answer is not None:
        answer()
    elif not ours and abandoned and abandoned in blocked["intercepts"]:
        _release(replay["network"], blocked)
