"""Answers a replayed rerun's requests from a preserved run's recorded responses; mirrors core/src/network-replay.ts."""

from __future__ import annotations

import json
import logging
import os
import re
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
from .frames import network_row_id
from .ordered_replay import (
    HeldRequest,
    OrderedReplay,
    is_order_replay_result,
    replay_request_key,
    replays_in_order,
    without_fragment,
)

_log = logging.getLogger(LOGGER_NAME)

# encodeURIComponent's unescaped set, which quote() would otherwise escape.
_URI_COMPONENT_SAFE = "!*'()"
# A BiDi string pattern unescapes `\` and refuses an unescaped `(`, `)`, `*`, `{` or `}`.
_PATTERN_SPECIALS = re.compile(r"[\\*(){}]")


def responses_path(test_uid: str) -> str:
    """`BASELINE_API.responses` for one preserved test, encoded as `baselineResponsesPath` does."""
    return BASELINE_RESPONSES_PATH.replace(":testUid", quote(test_uid, safe=_URI_COMPONENT_SAFE))


class ReplayResponder:
    """Picks the recorded response for each request, counting calls per method and URL from the first test's start."""

    def __init__(self, responses: List[Dict[str, Any]]) -> None:
        self._by_key: Dict[str, Dict[int, Dict[str, Any]]] = {}
        self._calls: Dict[str, int] = {}
        self._counting = False
        # Since the last report (``take_counts``): calls answered from the recording, and calls that reached the server.
        self._served = 0
        self._unserved: List[str] = []
        # Why a session of this replay intercepts nothing, so its requests reach the server; kept, as it stays so.
        self._not_intercepted: Optional[str] = None
        # Selenium runs each event callback on a thread of its own.
        self._lock = threading.Lock()
        self._page_load_urls = {without_fragment(r["url"]) for r in responses if r.get("pageLoad")}
        for response in responses:
            key = replay_request_key(response["method"], response["url"])
            self._by_key.setdefault(key, {})[response["occurrence"]] = response

    def urls(self, page_loads: bool = True) -> List[str]:
        """The URLs worth intercepting, once each in recorded order, without a page load's where ``page_loads`` is False."""
        urls = dict.fromkeys(key.split(" ", 1)[1] for key in self._by_key)
        return [url for url in urls if page_loads or url not in self._page_load_urls]

    def is_page_load(self, url: str) -> bool:
        """Whether the recording loaded a page from this URL, which a session that holds no page loads must not intercept."""
        return without_fragment(url) in self._page_load_urls

    def page_load_url_count(self) -> int:
        return len(self._page_load_urls)

    def start_test(self) -> None:
        self._counting = True

    def answer(self, method: str, url: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            if not self._counting:
                return None
            key = replay_request_key(method, url)
            call = self._calls.get(key, 0)
            self._calls[key] = call + 1
            response = self._by_key.get(key, {}).get(call)
            if response is not None:
                self._served += 1
            else:
                self._unserved.append(f"{method} {url}")
            return response

    def refused(self, method: str, url: str) -> None:
        """The browser refused a recorded response it was given, so the call reached the server after all."""
        with self._lock:
            self._served -= 1
            self._unserved.append(f"{method} {url} (the browser refused its recorded response)")

    def not_intercepting(self, why: str) -> None:
        """A session of this replay could not intercept its requests: why, for every report from now on."""
        with self._lock:
            if self._not_intercepted is None:
                self._not_intercepted = why

    def take_counts(self) -> ReplayReport:
        """What was served since the last call, for the test's report; mirrors core ``ReplayResponder.takeCounts``."""
        with self._lock:
            counts: ReplayReport = {"served": self._served, "unserved": self._unserved}
            if self._not_intercepted is not None:
                counts["notIntercepted"] = self._not_intercepted
            self._served = 0
            self._unserved = []
            return counts


# ChromeDriver and EdgeDriver run a BiDi command only once a running classic one returns, and a click that loads a page waits for it.
_CHROME_DRIVER_BROWSERS = {"chrome", "chromium", "chrome-headless-shell", "msedge", "microsoftedge", "microsoft edge"}


def replays_page_loads(capabilities: Any) -> bool:
    """Whether a replayed rerun may hold this session's page loads: never under ChromeDriver or EdgeDriver."""
    name = capabilities.get("browserName") if isinstance(capabilities, dict) else None
    return str(name or "").lower() not in _CHROME_DRIVER_BROWSERS


def add_intercept_params(urls: List[str]) -> Dict[str, Any]:
    return {
        "phases": ["beforeRequestSent"],
        "urlPatterns": [{"type": "string", "pattern": _PATTERN_SPECIALS.sub(r"\\\g<0>", url)} for url in urls],
    }


def provide_response_params(request_id: str, response: Dict[str, Any]) -> Dict[str, Any]:
    params: Dict[str, Any] = {
        "request": request_id,
        "statusCode": response["status"],
        "headers": [
            {"name": name, "value": {"type": "string", "value": value}}
            for name, value in response["headers"].items()
        ],
        "body": {"type": "string", "value": response["body"]},
    }
    if response.get("statusText"):
        params["reasonPhrase"] = response["statusText"]
    return params


def blocked_request_of(params: Any) -> Optional[Dict[str, Any]]:
    """A `network.beforeRequestSent` event's blocked request, or None for one no intercept holds."""
    if not isinstance(params, dict) or not params.get("isBlocked"):
        return None
    request = params.get("request") or {}
    if not request.get("request"):
        return None
    blocked = {
        "request": request["request"],
        "method": request.get("method") or "GET",
        "url": request.get("url") or "",
        "intercepts": params.get("intercepts") or [],
        "rowId": network_row_id(request["request"], params.get("redirectCount")),
    }
    # A page load or form submit: the command that started it waits for it, so no later turn can release it.
    if params.get("navigation"):
        blocked["navigation"] = True
    return blocked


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
    except Exception as exc:  # noqa: BLE001 — replay is best-effort; the run goes to the server
        _log.warning("replay: could not read the recorded responses (%s); requests go to the server", exc)
        return None
    responses = body.get("responses") if isinstance(body, dict) else None
    if not isinstance(responses, list):
        _log.warning("replay: the backend has no recorded responses; requests go to the server")
        return None
    recording: Dict[str, Any] = {"responses": responses}
    order = body.get("order")
    if isinstance(order, dict) and replays_in_order(order.get("events"), order.get("commands")):
        recording["order"] = order
    return recording


def _execute(network: Any, method: str, params: Dict[str, Any]) -> Any:
    # selenium has no public way to send one BiDi command; its generated modules send through the same pair.
    from selenium.webdriver.common.bidi.common import command_builder

    return network._conn.execute(command_builder(method, params))


def _send(replay: Dict[str, Any], blocked: Dict[str, Any], response: Optional[Dict[str, Any]]) -> None:
    network = replay["network"]
    try:
        if response is not None:
            # Noted before the answer is sent: the hop's closing event, handled on a thread of its own, can only follow it.
            replay["answered"].add(blocked["rowId"])
            try:
                _execute(network, "network.provideResponse", provide_response_params(blocked["request"], response))
                return
            except Exception as exc:  # noqa: BLE001 — a held request must be released, so it goes to the server
                replay["answered"].discard(blocked["rowId"])
                replay["responder"].refused(blocked["method"], blocked["url"])
                _log.warning("replay: %s %s was not answered (%s)", blocked["method"], blocked["url"], exc)
        _execute(network, "network.continueRequest", {"request": blocked["request"]})
    except Exception as exc:  # noqa: BLE001 — a request the browser no longer holds needs nothing more
        _log.warning("replay: %s %s was not answered (%s)", blocked["method"], blocked["url"], exc)


def _fail(replay: Dict[str, Any], blocked: Dict[str, Any]) -> None:
    """Fails a held request, as the recorded run's request failed."""
    try:
        _execute(replay["network"], "network.failRequest", {"request": blocked["request"]})
    except Exception as exc:  # noqa: BLE001, a request the browser no longer holds needs nothing more
        _log.warning("replay: %s %s was not failed (%s)", blocked["method"], blocked["url"], exc)


def _held_or_now(
    replay: Dict[str, Any], blocked: Dict[str, Any], response: Optional[Dict[str, Any]]
) -> Optional[Callable[[], None]]:
    """Under ``replay['lock']``, beside picking its response: in an ordered replay, queues a request the recording
    ordered for its turn, so the queue keeps the order the requests started in, as their responses were numbered.
    Returns what answers it now, for the caller to run outside the lock (no browser call is made under it), or None
    once it waits for its turn."""
    ordered: Optional[OrderedReplay] = replay.get("ordered")
    answer = lambda: _send(replay, blocked, response)  # noqa: E731
    if ordered is None or blocked.get("navigation") or not ordered.claims(blocked["method"], blocked["url"]):
        return answer
    held = HeldRequest(blocked["method"], blocked["url"], answer, lambda: _fail(replay, blocked))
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
                self._responder = ReplayResponder(recording["responses"])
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


def prepare_ordered(driver: Any, run_script: Callable[..., Any]) -> Optional[OrderedReplay]:
    """In a replayed rerun of a run that recorded its order: switches this session's pages to replay mode, so ``arm``
    holds the requests the recording answered until their turn. Before the collector's preload, so the replay's runs
    ahead of it; mirrors core ``NetworkReplaySession.prepareOrdered``."""
    recording = _process.recording()
    order = recording.get("order") if recording else None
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
    return report


def stop() -> None:
    """At the run's end: the ordered replay reports what it released and removes its preloads."""
    with _process.lock:
        ordered, _process.ordered = _process.ordered, None
    if ordered is not None:
        ordered.stop()


def _release(network: Any, blocked: Dict[str, Any]) -> None:
    try:
        _execute(network, "network.continueRequest", {"request": blocked["request"]})
    except Exception as exc:  # noqa: BLE001 — a request the browser no longer holds needs nothing more
        _log.warning("replay: %s %s was not released (%s)", blocked["method"], blocked["url"], exc)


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
    if not page_loads and responder.page_load_url_count():
        _log.info(
            "replay: %d page-load URL(s) reach the server: ChromeDriver cannot answer a page load held while a "
            "click or other WebDriver command waits for it",
            responder.page_load_url_count(),
        )
    if not urls:
        _log.info("replay: the preserved run recorded no responses to serve")
        return False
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
            lambda _cancelled: _execute(network, "network.addIntercept", add_intercept_params(urls)),
            BIDI_SETUP_TIMEOUT_S,
            None,
            "network.addIntercept",
            undo=abandon_late,
        )
    except Exception as exc:  # noqa: BLE001 — replay is best-effort; the run goes to the server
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
            _held_or_now(replay, blocked, responder.answer(blocked["method"], blocked["url"]))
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
            _held_or_now(replay, blocked, replay["responder"].answer(blocked["method"], blocked["url"]))
            if ours
            else None
        )
    if answer is not None:
        answer()
    elif not ours and abandoned and abandoned in blocked["intercepts"]:
        _release(replay["network"], blocked)
