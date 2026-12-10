"""Answers a replayed rerun's requests from a preserved run's recorded responses; mirrors core/src/network-replay.ts."""

from __future__ import annotations

import json
import logging
import os
import re
import threading
import urllib.request
from typing import Any, Callable, Dict, List, Mapping, Optional
from urllib.parse import quote

from ._contract import (
    BASELINE_RESPONSES_PATH,
    BASELINE_RESPONSES_TIMEOUT_S,
    ENV_REPLAY_FROM,
    ENV_REUSE_HOST,
    ENV_REUSE_PORT,
)
from .capture_calls import BIDI_SETUP_TIMEOUT_S, call_with_timeout
from .constants import LOGGER_NAME
from .frames import network_row_id

_log = logging.getLogger(LOGGER_NAME)

# encodeURIComponent's unescaped set, which quote() would otherwise escape.
_URI_COMPONENT_SAFE = "!*'()"
# A BiDi string pattern unescapes `\` and refuses an unescaped `(`, `)`, `*`, `{` or `}`.
_PATTERN_SPECIALS = re.compile(r"[\\*(){}]")


def responses_path(test_uid: str) -> str:
    """`BASELINE_API.responses` for one preserved test, encoded as `baselineResponsesPath` does."""
    return BASELINE_RESPONSES_PATH.replace(":testUid", quote(test_uid, safe=_URI_COMPONENT_SAFE))


def _key(method: str, url: str) -> str:
    return f"{method.upper()} {url}"


class ReplayResponder:
    """Picks the recorded response for each request, counting calls per method and URL from the first test's start."""

    def __init__(self, responses: List[Dict[str, Any]]) -> None:
        self._by_key: Dict[str, Dict[int, Dict[str, Any]]] = {}
        self._calls: Dict[str, int] = {}
        self._counting = False
        # Selenium runs each event callback on a thread of its own.
        self._lock = threading.Lock()
        self._page_load_urls = {response["url"] for response in responses if response.get("pageLoad")}
        for response in responses:
            key = _key(response["method"], response["url"])
            self._by_key.setdefault(key, {})[response["occurrence"]] = response

    def urls(self, page_loads: bool = True) -> List[str]:
        """The URLs worth intercepting, once each in recorded order, without a page load's where ``page_loads`` is False."""
        urls = dict.fromkeys(key.split(" ", 1)[1] for key in self._by_key)
        return [url for url in urls if page_loads or url not in self._page_load_urls]

    def page_load_url_count(self) -> int:
        return len(self._page_load_urls)

    def start_test(self) -> None:
        self._counting = True

    def answer(self, method: str, url: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            if not self._counting:
                return None
            key = _key(method, url)
            call = self._calls.get(key, 0)
            self._calls[key] = call + 1
            return self._by_key.get(key, {}).get(call)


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
    return {
        "request": request["request"],
        "method": request.get("method") or "GET",
        "url": request.get("url") or "",
        "intercepts": params.get("intercepts") or [],
        "rowId": network_row_id(request["request"], params.get("redirectCount")),
    }


def fetch_replay_responses(
    env: Mapping[str, str] = os.environ,
    opener: Callable[..., Any] = urllib.request.urlopen,
) -> Optional[List[Dict[str, Any]]]:
    """The preserved run's responses when this process is a replayed rerun; None otherwise or when unreachable."""
    test_uid, host, port = env.get(ENV_REPLAY_FROM), env.get(ENV_REUSE_HOST), env.get(ENV_REUSE_PORT)
    if not (test_uid and host and port):
        return None
    try:
        url = f"http://{host}:{port}{responses_path(test_uid)}"
        with opener(url, timeout=BASELINE_RESPONSES_TIMEOUT_S) as res:
            responses = json.loads(res.read().decode("utf-8")).get("responses")
    except Exception as exc:  # noqa: BLE001 — replay is best-effort; the run goes to the server
        _log.warning("replay: could not read the recorded responses (%s); requests go to the server", exc)
        return None
    if not isinstance(responses, list):
        _log.warning("replay: the backend has no recorded responses; requests go to the server")
        return None
    return responses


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
                _log.warning("replay: %s %s was not answered (%s)", blocked["method"], blocked["url"], exc)
        _execute(network, "network.continueRequest", {"request": blocked["request"]})
    except Exception as exc:  # noqa: BLE001 — a request the browser no longer holds needs nothing more
        _log.warning("replay: %s %s was not answered (%s)", blocked["method"], blocked["url"], exc)


class _ProcessReplay:
    """One responder per process, since the backend numbers a suite's calls across tests whichever driver made them."""

    def __init__(self) -> None:
        self._fetched = False
        self._responder: Optional[ReplayResponder] = None
        # A test can start before any driver exists (a fixture builds it), so the start is kept for the responder.
        self.test_started = False

    def responder(self) -> Optional[ReplayResponder]:
        if not self._fetched:
            self._fetched = True
            responses = fetch_replay_responses()
            self._responder = ReplayResponder(responses) if responses is not None else None
            if self._responder is not None and self.test_started:
                self._responder.start_test()
        return self._responder

    def start_test(self) -> None:
        self.test_started = True
        if self._responder is not None:
            self._responder.start_test()


_process = _ProcessReplay()


def _release(network: Any, blocked: Dict[str, Any]) -> None:
    try:
        _execute(network, "network.continueRequest", {"request": blocked["request"]})
    except Exception as exc:  # noqa: BLE001 — a request the browser no longer holds needs nothing more
        _log.warning("replay: %s %s was not released (%s)", blocked["method"], blocked["url"], exc)


def arm(driver: Any, stats: Dict[str, Any], test_running: bool) -> bool:
    """In a replayed rerun, intercept the recorded URLs on this driver; the BiDi request handler answers them."""
    responder = _process.responder()
    if responder is None:
        return False
    if test_running:
        responder.start_test()
    page_loads = replays_page_loads(getattr(driver, "caps", None))
    urls = responder.urls(page_loads)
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
        _log.warning("replay: network.addIntercept gave no intercept id; requests go to the server")
        return False
    # Numbered under the lock, so a request arriving now cannot take a buffered earlier one's response.
    with replay["lock"]:
        replay["intercept"] = intercept
        held = [
            (blocked, responder.answer(blocked["method"], blocked["url"]))
            for blocked in replay["early"]
            if intercept in blocked["intercepts"]
        ]
        replay["early"] = []
    for blocked, response in held:
        _send(replay, blocked, response)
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
        response = replay["responder"].answer(blocked["method"], blocked["url"]) if ours else None
    if ours:
        _send(replay, blocked, response)
    elif abandoned and abandoned in blocked["intercepts"]:
        _release(replay["network"], blocked)
