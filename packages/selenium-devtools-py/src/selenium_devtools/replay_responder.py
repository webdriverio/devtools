"""Picks the recorded call a replayed request stands for; mirrors core/src/replay-responder.ts."""

from __future__ import annotations

import threading
from typing import Any, Dict, List, Optional

from ._wire_types import ReplayReport
from .replay_guard import replay_path_key, replay_request_key, without_fragment


def _calls_of(responses: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """The calls the responses stand for, without the request list: a gap in a URL's occurrences is a call the recording
    made but kept no body for. Mirrors core ``callsOf``."""
    counted: Dict[str, int] = {}
    calls: List[Dict[str, Any]] = []
    for response in responses:
        key = replay_request_key(response["method"], response["url"])
        start = counted.get(key, 0)
        counted[key] = max(start, response["occurrence"] + 1)
        calls.extend(
            {
                "method": response["method"],
                "url": response["url"],
                "occurrence": call,
                "pageLoad": response.get("pageLoad"),
            }
            for call in range(start, response["occurrence"] + 1)
        )
    return calls


def _turn_key(key: str, page_load: bool) -> str:
    """Page loads and calls to one URL are counted apart: a browser can hold the one and not the other."""
    return f"page {key}" if page_load else key


class ReplayResponder:
    """Picks the recorded call for each request, counting calls per method and URL from the first test's start; mirrors
    core ``ReplayResponder``."""

    def __init__(self, responses: List[Dict[str, Any]], requests: Optional[List[Dict[str, Any]]] = None) -> None:
        self._responses: Dict[str, Dict[int, Dict[str, Any]]] = {}
        self._by_key: Dict[str, List[Dict[str, Any]]] = {}
        self._by_path: Dict[str, List[Dict[str, Any]]] = {}
        self._calls: Dict[str, int] = {}
        self._counting = False
        # Since the last report (``take_counts``): calls answered from the recording, and calls that reached the server.
        self._served = 0
        self._unserved: List[str] = []
        self._without_cookies: List[str] = []
        # Why a session of this replay intercepts nothing, so its requests reach the server; kept, as it stays so.
        self._not_intercepted: Optional[str] = None
        # Selenium runs each event callback on a thread of its own.
        self._lock = threading.Lock()
        # The URLs to hold, in recorded order: every one with a kept body, and every fetch or XHR the recording made,
        # hooks' and body-less ones included; a page's own resources are left alone, as a held one can stall a page
        # load a classic command waits on. A page whose body was not kept is held only to be let through, so the report
        # tells that the server answered it. Page loads come from either list, kept body or not.
        requested = [*(requests or []), *responses]
        held = [*(r for r in requests or [] if r.get("call") or r.get("unkept")), *responses]
        self._urls = list(dict.fromkeys(without_fragment(r["url"]) for r in held))
        self._page_load_urls = {without_fragment(r["url"]) for r in requested if r.get("pageLoad")}
        self._page_load_paths = {replay_path_key("GET", r["url"]) for r in requested if r.get("pageLoad")}
        for response in responses:
            key = replay_request_key(response["method"], response["url"])
            self._responses.setdefault(key, {})[response["occurrence"]] = response
        if requests is None:
            calls = _calls_of(responses)
        else:
            counted: Dict[str, int] = {}
            calls = []
            for request in requests:
                if request.get("beforeTest"):
                    continue
                key = replay_request_key(request["method"], request["url"])
                calls.append(
                    {
                        "method": request["method"],
                        "url": request["url"],
                        "occurrence": counted.get(key, 0),
                        "pageLoad": request.get("pageLoad"),
                        **({"unanswered": True} if request.get("unanswered") else {}),
                        **({"failed": True} if request.get("failed") else {}),
                    }
                )
                counted[key] = counted.get(key, 0) + 1
        turns: Dict[str, int] = {}
        for call in calls:
            page_load = bool(call.get("pageLoad"))
            key = replay_request_key(call["method"], call["url"])
            turn_key = _turn_key(key, page_load)
            recorded = {
                "url": call["url"],
                # Its response's: the backend numbers a URL's page loads and calls together.
                "key": key,
                "occurrence": call["occurrence"],
                # Its place among the page loads, or the calls, to its method and URL.
                "turn": turns.get(turn_key, 0),
                "taken": False,
                **({"unanswered": True} if call.get("unanswered") else {}),
                **({"failed": True} if call.get("failed") else {}),
            }
            turns[turn_key] = turns.get(turn_key, 0) + 1
            self._by_key.setdefault(turn_key, []).append(recorded)
            if not page_load:
                self._by_path.setdefault(replay_path_key(call["method"], call["url"]), []).append(recorded)

    def urls(self, page_loads: bool = True) -> List[str]:
        """The URLs worth intercepting, once each in recorded order, without a page load's where ``page_loads`` is False."""
        return [url for url in self._urls if page_loads or url not in self._page_load_urls]

    def is_page_load(self, url: str) -> bool:
        """Whether the recording loaded a page from this URL, which a session that holds no page loads must not intercept."""
        return without_fragment(url) in self._page_load_urls

    def shares_path_with_page_load(self, url: str) -> bool:
        """Whether a page was loaded from this URL's path: held by its path, such a page load would be held too."""
        return replay_path_key("GET", url) in self._page_load_paths

    def page_loads(self) -> List[str]:
        """The URLs of the page loads to hold: those the recording kept, and those it did not, to report them."""
        return [url for url in self._urls if self.is_page_load(url)]

    def start_test(self) -> None:
        self._counting = True

    def match(self, method: str, url: str, navigation: bool = False) -> Dict[str, Any]:
        """The recorded call this request stands for: ``{"kind": "uncounted"}`` before the test starts,
        ``{"kind": "recorded", "url", "response"?, "unanswered"?, "failed"?}``, or ``{"kind": "unrecorded"}`` for a call the recording lacks.
        A page load (``navigation``) stands for a page load at its own URL only: never for a fetch, nor for the page of
        another query."""
        with self._lock:
            if not self._counting:
                return {"kind": "uncounted"}
            key = _turn_key(replay_request_key(method, url), navigation)
            call = self._calls.get(key, 0)
            self._calls[key] = call + 1
            recorded = next(
                (each for each in self._by_key.get(key, []) if each["turn"] == call and not each["taken"]),
                None,
            )
            if recorded is None and not navigation:
                same_path = self._by_path.get(replay_path_key(method, url), [])
                recorded = next((each for each in same_path if not each["taken"]), None)
            if recorded is None:
                return {"kind": "unrecorded"}
            recorded["taken"] = True
            if recorded.get("unanswered"):
                return {"kind": "recorded", "url": recorded["url"], "unanswered": True}
            if recorded.get("failed"):
                self._served += 1
                return {"kind": "recorded", "url": recorded["url"], "failed": True}
            matched: Dict[str, Any] = {"kind": "recorded", "url": recorded["url"]}
            response = self._responses.get(recorded["key"], {}).get(recorded["occurrence"])
            if response is not None:
                matched["response"] = response
                self._served += 1
                if response.get("cookiesWithheld"):
                    self._without_cookies.append(f"{method} {url}")
            else:
                self._unserved.append(f"{method} {url}")
            return matched

    def reached_server(self, method: str, url: str, why: Optional[str] = None) -> None:
        """A held call reached the server after all: a page load the recording does not have, or one whose recorded
        response the browser refused (then ``why``, and it no longer counts as served). Mirrors core
        ``ReplayResponder.reachedServer``."""
        with self._lock:
            if why:
                self._served -= 1
            self._unserved.append(f"{method} {url}" + (f" ({why})" if why else ""))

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
            if self._without_cookies:
                counts["withoutCookies"] = self._without_cookies
            self._served = 0
            self._unserved = []
            self._without_cookies = []
            return counts
