"""Replays a recorded run in its recorded order (loose mode); mirrors ``core/src/ordered-replay.ts``.

Each fetch or XHR the recording answered is held at the intercept. Before each test command, every event the page saw
before that command in the recording is released one at a time (an answer given, a timer or frame fired, an input
awaited), each once the page has settled after the last. What the replay cannot follow (a request the page never makes,
a timer it never sets) is skipped and noted.

Synchronous: the test's thread runs the scheduler inside the patched ``WebDriver.execute``, while Selenium delivers each
held request on a thread of its own. The held queues are the only state those threads touch, under a lock of their own
that is never held across a page or BiDi call. The scheduler's own state takes a separate lock, held through the page
steps and answers it releases; no BiDi thread ever takes that one, so holding it there cannot block their callbacks.
"""

from __future__ import annotations

import logging
import math
import threading
import time
from typing import Any, Callable, Dict, List, NamedTuple, Optional, Protocol, Set, Tuple, Union

from ._contract import ORDER_REPLAY_SETTLE_S, REPLAY_ORDER_GLOBAL
from ._wire_types import OrderedReplayReport
from .constants import INPUT_COMMANDS, LOGGER_NAME

_log = logging.getLogger(LOGGER_NAME)

#: How long a replay waits for the page to make a request it is about to answer, or to reach a new document.
REQUEST_WITHIN_S = 1.0
_POLL_S = 0.005
_DOC_POLL_S = 0.05
_RELEASED = "released"
_LEFT = "its page was left"
#: How many recorded commands ahead a replayed command is looked for, past rows the run folded or did not place.
COMMAND_LOOKAHEAD = 5


def order_replay_preload() -> str:
    """The preload an ordered replay registers before the collector's; byte for byte shared ``orderReplayPreload``."""
    return f"() => {{ if (window === window.top) {{ window.{REPLAY_ORDER_GLOBAL} = true }} }}"


def without_fragment(url: str) -> str:
    """A URL as a browser sends it: without its fragment."""
    return url.split("#")[0]


def replay_request_key(method: str, url: str) -> str:
    """A request's identity in a replay; mirrors core ``replayRequestKey``."""
    return f"{method.upper()} {without_fragment(url)}"


def _place(event: Dict[str, Any]) -> Tuple[float, float]:
    """Where an event falls in a run: documents in the order they started, then its place in its document."""
    return (event["doc"], event["seq"])


def replays_in_order(order_events: Any, commands: Any) -> bool:
    """Whether a run recorded an order a replay can follow; mirrors shared ``replaysInOrder``."""
    return bool(order_events) and any(isinstance(c, dict) and c.get("pageSeq") is not None for c in commands or [])


def is_order_replay_result(value: Any) -> bool:
    """Whether a page step answered with an ``OrderReplayResult``; the page is untrusted, so its answer is checked."""
    if not isinstance(value, dict):
        return False
    doc = value.get("doc")
    return (
        isinstance(value.get("seen"), bool)
        and isinstance(value.get("settled"), bool)
        and isinstance(doc, (int, float))
        and not isinstance(doc, bool)
        and math.isfinite(doc)
    )


def _is_answer(event: Dict[str, Any]) -> bool:
    return event.get("kind") in ("answer", "answer-failed")


def describe_event(event: Dict[str, Any]) -> str:
    if _is_answer(event):
        return f"{event['kind']} {event.get('method')} {event.get('url')}"
    if event.get("kind") == "input":
        return f"input {event.get('input') or ''} on {event.get('target') or 'the page'}"
    made = event.get("made")
    return f"{event.get('kind')} {'?' if made is None else made}"


class OrderPage(Protocol):
    """The page calls an ordered replay makes, through the adapter's driver."""

    def step(self, step: Dict[str, Any]) -> Optional[Dict[str, Any]]: ...

    def add_preload_script(self, function_declaration: str) -> Any: ...

    def remove_preload_script(self, script_id: Any) -> None: ...


class HeldRequest(NamedTuple):
    """A request held at the intercept, and how to let it go: each settles once the browser has it."""

    method: str
    url: str
    answer: Callable[[], None]
    fail: Callable[[], None]


def _nothing() -> None:
    return None


class OrderedReplay:
    def __init__(self, order: Dict[str, Any], log: logging.Logger = _log) -> None:
        self._events: List[Dict[str, Any]] = sorted(order.get("events") or [], key=_place)
        self._commands: List[Dict[str, Any]] = list(order.get("commands") or [])
        self._log = log
        self._answered: Set[str] = {
            replay_request_key(e.get("method") or "GET", e.get("url") or "") for e in self._events if _is_answer(e)
        }
        self._page: Optional[OrderPage] = None
        # Which driver's session the replay follows: one browser at a time, the first that took the preload, until it
        # quits. Core keeps one page too (a WebdriverIO worker drives one browser); here two drivers can coexist.
        self._page_key: Optional[int] = None
        self._next = 0
        self._command_at = 0
        self._window_end: Optional[Tuple[float, float]] = None
        self._held: Dict[str, List[HeldRequest]] = {}
        self._lock = threading.Lock()
        self.released = 0
        self.skipped: List[str] = []
        # What the running test released and skipped, for its report (``take_report``).
        self._test_released = 0
        self._test_skipped: List[str] = []
        # Whether the running test matched a recorded command, which tells whose recorded commands it is running.
        self._test_matched = False
        self._preloads: List[Tuple[OrderPage, Any]] = []
        self._docs: Dict[float, float] = {}
        self._page_docs: Set[float] = set()
        self._taken_calls: Dict[str, Set[int]] = {}
        #: Recorded answers whose requests were answered early, at a test's end, by ``doc key call``.
        self._answered_early: Set[str] = set()
        self._pass_through = False
        #: Set once the replay has stopped: a request still reaching a live intercept is answered at once.
        self._stopped = False
        # Core runs its releases one after another (`#serially`); here a test's threads may each drive a browser, so
        # the scheduler's own state is released under a lock of its own, which the BiDi threads never take.
        self._releasing = threading.RLock()

    @property
    def armed(self) -> bool:
        """Whether a page of this replay was switched to replay mode."""
        return bool(self._preloads)

    def follows(self, driver: Any) -> bool:
        """Whether this driver's session is the one the replay follows: another one's commands release nothing."""
        return self._page is not None and self._page_key == id(driver)

    def forget(self, driver: Any) -> None:
        """The followed driver quit: the next session to take the preload is followed instead."""
        if self._page_key == id(driver):
            self._page, self._page_key = None, None

    def arm_page(self, page: OrderPage, driver: Any = None) -> bool:
        """Switches the session's future documents to replay mode, ahead of the collector's own preload. While another
        driver's session is followed, this one is not armed, and replays its responses without their order."""
        key = None if driver is None else id(driver)
        if self._page is not None and self._page_key != key:
            self._log.info(
                "ordered replay: follows one browser at a time; this session's responses are replayed without their order"
            )
            return False
        try:
            script_id = page.add_preload_script(order_replay_preload())
        except Exception as exc:  # noqa: BLE001, the data replay still answers, only not in order
            self._log.warning(
                "ordered replay: could not prepare the page (%s); responses are replayed without their order", exc
            )
            return False
        # Only a page that took the preload replays: one that refused it must not take an armed session's place.
        self._page, self._page_key = page, key
        self._preloads.append((page, script_id))
        return True

    def claims(self, method: str, url: str) -> bool:
        """Whether a held request is one the recording answered in its order, so it waits for its turn."""
        return replay_request_key(method, url) in self._answered

    def urls(self) -> List[str]:
        """The URLs whose answers or failures the recording ordered, for the intercept."""
        return list(dict.fromkeys(without_fragment(e.get("url") or "") for e in self._events if _is_answer(e)))

    def pass_through(self, on: bool) -> None:
        """While a test script runs in the page: its requests are answered at once (``hold``)."""
        self._pass_through = on

    def hold(self, request: HeldRequest) -> None:
        """Holds a request for its turn. While a test script runs in the page it may wait on its own request, and no
        command comes to release it until it ends: it is answered at once, and keeps its place so later calls match."""
        if not self.enqueue(request):
            request.answer()

    def enqueue(self, request: HeldRequest) -> bool:
        """``hold`` without the answer: queues the request and says whether it waits for its turn (True), or must be
        answered at once by the caller (False: a test script runs, or the replay has stopped). Lets a caller queue it
        in the same section that picked its response, and answer it outside that section."""
        key = replay_request_key(request.method, request.url)
        with self._lock:
            queue = self._held.setdefault(key, [])
            if self._stopped:
                return False
            if self._pass_through:
                queue.append(HeldRequest(request.method, request.url, _nothing, _nothing))
                return False
            queue.append(request)
            return True

    def before_command(self, command: str, on_placed: Optional[Callable[[], None]] = None) -> None:
        """Before a top-level command: releases what the recording's page saw before this command started.
        ``on_placed`` is called once the command's own place is reached, before what an input command's own input
        follows, so its row starts there and a mark read in a replayed recording sits where the recorded one did."""
        with self._releasing:
            self._before_command(command, on_placed)

    def _before_command(self, command: str, on_placed: Optional[Callable[[], None]]) -> None:
        window = self._commands[self._command_at : self._command_at + COMMAND_LOOKAHEAD]
        at = next((i for i, recorded in enumerate(window) if recorded.get("command") == command), -1)
        if at < 0:
            self._window_end = None
            return
        index = self._command_at + at
        self._command_at = index + 1
        self._test_matched = True
        place = self._commands[index]["pageSeq"]
        until = self._commands[index].get("until")
        following = self._commands[index + 1]["pageSeq"] if index + 1 < len(self._commands) else None
        next_place = _place(following) if following else (place["doc"], math.inf)
        # A command that waited on the page recorded where it returned: what came after that is the next command's.
        self._window_end = end = _place(until) if until and _place(until) < next_place else next_place
        self._release_through(_place(place), stop_at_input=False)
        if on_placed is not None:
            on_placed()
        if command in INPUT_COMMANDS and self._input_before(end):
            self._release_ready_before(end)

    def _release_ready_before(self, end: Tuple[float, float]) -> None:
        """Before a command that sends input. Its place is read before it runs, so what reached the page between that
        read and its input was recorded after the place but before the input; released here, it stays ahead of the
        input. Only what already exists qualifies, since the command cannot have caused it: an answer whose request is
        held, a timer or frame the page holds. The first event that does not exist yet (a timer a ``pointerdown``
        handler sets, say) ends it, and it and what follows wait for the command, as before. Mirrors core
        ``#releaseReadyBefore``."""
        while self._next < len(self._events):
            event = self._events[self._next]
            if _place(event) > end or event.get("kind") == "input":
                return
            if _is_answer(event):
                if not self._is_held(event):
                    return
                self._next += 1
                self._release(event)
            elif self._fired_if_held(event):
                self._next += 1
                self.released += 1
                self._test_released += 1
            else:
                return

    def _fired_if_held(self, event: Dict[str, Any]) -> bool:
        """Fires a timer or frame the page already holds; False, with nothing skipped, when it does not hold it yet."""
        page = self._page
        doc = self._page_doc_of(page, event) if page is not None else _LEFT
        if page is None or isinstance(doc, str):
            return False
        result = page.step({"step": "fire", "event": event, "doc": doc})
        if result and result["seen"] and not result["settled"]:
            self._log.warning(
                "ordered replay: %s still had handlers reading a body after %g s; the next event is released anyway",
                describe_event(event),
                ORDER_REPLAY_SETTLE_S,
            )
        return bool(result and result["seen"] is True)

    def _is_held(self, event: Dict[str, Any]) -> bool:
        """Whether the request an answer goes to is already held, without taking it (``_held_now``)."""
        key = replay_request_key(event.get("method") or "GET", event.get("url") or "")
        call = event.get("call") or 0
        with self._lock:
            if f"{event['doc']} {key} {call}" in self._answered_early:
                return True
            taken = self._taken_calls.get(f"{event['doc']} {key}", set())
            index = call - sum(1 for done in taken if done < call)
            queue = self._held.get(key) or []
            return 0 <= index < len(queue)

    def _input_before(self, end: Tuple[float, float]) -> bool:
        """Whether the next input the recording's page saw comes no later than ``end``."""
        for event in self._events[self._next :]:
            if _place(event) > end:
                return False
            if event.get("kind") == "input":
                return True
        return False

    def release_ready_in_window(self) -> None:
        """Before a command that blocks inside the browser (an async test script, a find under an implicit
        wait): ChromeDriver answers no BiDi call while a classic command runs, so what the recorded page saw while it
        ran is released ahead of it, up to the next input, as far as it exists already (``_release_ready_before``).
        Python only: core's commands that wait poll from the client, where ``whileWaiting`` releases between polls."""
        with self._releasing:
            if self._window_end is not None:
                self._release_ready_before(self._window_end)

    def while_waiting(self) -> None:
        """While a command waits on the page: releases what the recording's page saw while it ran, up to the next
        input, which only the command after it can cause."""
        with self._releasing:
            if self._window_end is not None:
                self._release_through(self._window_end, stop_at_input=True)

    def _take_unreached(self) -> List[str]:
        """The ending test's recorded commands it never reached, which the replay then moves past; only the test's own, as a
        preserved suite's later tests keep theirs. Whose they are is told by the last command the test matched, so a test
        that matched none, or a recording that names no test for its commands, counts none. Mirrors core
        ``OrderedReplay.#takeUnreached``."""
        commands = self._commands
        matched, self._test_matched = self._test_matched, False
        test = commands[self._command_at - 1].get("test") if matched and self._command_at > 0 else None
        if test is None:
            return []
        unreached: List[str] = []
        while self._command_at < len(commands) and commands[self._command_at].get("test") == test:
            unreached.append(commands[self._command_at]["command"])
            self._command_at += 1
        return unreached

    def take_report(self) -> OrderedReplayReport:
        """What the replay did since the last report: the running test's part of it. Mirrors core
        ``OrderedReplay.takeReport``; this scheduler compares no pages, so ``checked`` is False."""
        with self._lock:
            unreached = self._take_unreached()
            report: OrderedReplayReport = {
                "released": self._test_released,
                "skipped": self._test_skipped,
                "unreached": unreached,
                "checked": False,
            }
            self._test_released = 0
            self._test_skipped = []
            return report

    def release_held(self) -> None:
        """At a test's end: answers every request still held, so none waits on a turn that will not come. Each is
        tied to its own call in the page's current document, which then counts as answered, so a later call to the
        same URL is matched to its own event, and a document the page has left keeps nothing that could take a new
        document's request."""
        with self._lock:
            flushed = {key: list(queue) for key, queue in self._held.items() if queue}
            for queue in self._held.values():
                queue.clear()
            doc = self._current_doc()
            for key, requests in flushed.items() if doc is not None else ():
                taken = self._taken_calls.setdefault(f"{doc} {key}", set())
                # The queue holds a URL's calls in the order the page made them, so its nth request is the nth call
                # not yet taken (``_held_now``'s rule), whatever order the recording answered them in.
                call = 0
                for _request in requests:
                    while call in taken:
                        call += 1
                    taken.add(call)
                    self._answered_early.add(f"{doc} {key} {call}")
        for request in (request for requests in flushed.values() for request in requests):
            request.answer()

    def _current_doc(self) -> Optional[float]:
        """The recorded document the page is on: the last one a replay document stood for, else the next event's."""
        if self._docs:
            return next(reversed(list(self._docs)))
        return self._events[self._next]["doc"] if self._next < len(self._events) else None

    def stop(self) -> None:
        """At the run's end: logs what the replay released and skipped, and removes its preload from every session. A
        browser left open keeps its intercept, so what it asks for from now on is answered at once."""
        with self._lock:
            self._stopped = True
        self.release_held()
        skipped = len(self.skipped)
        self._log.info(
            "ordered replay: released %d recorded event(s) in order%s",
            self.released,
            f", skipped {skipped} the replay did not reach" if skipped else "",
        )
        preloads, self._preloads = self._preloads, []
        for page, script_id in preloads:
            try:
                page.remove_preload_script(script_id)
            except Exception as exc:  # noqa: BLE001, a session that has gone took its preload with it
                self._log.info("ordered replay: preload %s not removed (%s)", script_id, exc)

    def _release_through(self, place: Tuple[float, float], stop_at_input: bool) -> None:
        while self._next < len(self._events):
            event = self._events[self._next]
            if _place(event) > place:
                return
            if stop_at_input and event.get("kind") == "input":
                return
            self._next += 1
            self._release(event)

    def _release(self, event: Dict[str, Any]) -> None:
        page = self._page
        if page is None:
            return
        doc = self._page_doc_of(page, event)
        if isinstance(doc, str):
            outcome = doc
        else:
            try:
                outcome = self._release_in(page, event, doc)
            except Exception as exc:  # noqa: BLE001, one event the replay cannot place is skipped, not fatal
                outcome = str(exc)
        if outcome == _RELEASED:
            self.released += 1
            self._test_released += 1
            return
        # An answer the replay could not place still has to reach the page, or its request waits until the test ends.
        if _is_answer(event):
            held = self._held_now(event)
            if held is not None:
                held.answer()
        self._skip(event, outcome)

    def _release_in(self, page: OrderPage, event: Dict[str, Any], doc: float) -> str:
        """Releases one event in the replay's document ``doc``; ``_RELEASED``, or why it was skipped."""
        if _is_answer(event):
            expected = page.step({"step": "expect", "event": event, "doc": doc})
            if expected and expected["doc"] != doc:
                return _LEFT
            held = self._take(event)
            if held is None:
                return "the page never made the request"
            # Sent before the page is asked about it: ChromeDriver runs a BiDi command only once a classic one returns.
            (held.answer if event.get("kind") == "answer" else held.fail)()
            result = page.step({"step": "settle", "event": event, "doc": doc})
        elif event.get("kind") == "input":
            result = page.step({"step": "settle", "event": event, "nth": self._input_index(event), "doc": doc})
        else:
            result = page.step({"step": "fire", "event": event, "doc": doc})
        if result and result["seen"]:
            if not result["settled"]:
                self._log.warning(
                    "ordered replay: %s still had handlers reading a body after %g s; the next event is released anyway",
                    describe_event(event),
                    ORDER_REPLAY_SETTLE_S,
                )
            return _RELEASED
        return _LEFT if result and result["doc"] != doc else "the page did not see it"

    def _page_doc_of(self, page: OrderPage, event: Dict[str, Any]) -> Union[float, str]:
        """The replay's document that stands for the recorded event's: the first one the page reports for it that stands
        for no earlier recorded document. A page still on an earlier document (a navigation not finished) is asked again."""
        mapped = self._docs.get(event["doc"])
        if mapped is not None:
            return mapped
        deadline = time.monotonic() + REQUEST_WITHIN_S
        last_error: Optional[str] = None
        while True:
            try:
                reported = page.step({"step": "expect", "event": event})
            except Exception as exc:  # noqa: BLE001, asked again until the deadline
                last_error, reported = str(exc), None
            if reported and reported["doc"] not in self._page_docs:
                self._docs[event["doc"]] = reported["doc"]
                self._page_docs.add(reported["doc"])
                return reported["doc"]
            if time.monotonic() > deadline:
                return "no page of the replay took its page’s place" + (f" ({last_error})" if last_error else "")
            time.sleep(_DOC_POLL_S)

    def _input_index(self, event: Dict[str, Any]) -> int:
        """Which input of its document the event was: the page counts its own inputs the same way."""
        return sum(
            1 for e in self._events if e.get("kind") == "input" and e["doc"] == event["doc"] and e["seq"] < event["seq"]
        )

    def _held_now(self, event: Dict[str, Any]) -> Optional[HeldRequest]:
        """The held request the event's call stands for: the page makes a document's calls to one URL in call order, so
        call ``n`` is the held one after the earlier calls still held. None while it has not been made yet."""
        key = replay_request_key(event.get("method") or "GET", event.get("url") or "")
        call = event.get("call") or 0
        doc_key = f"{event['doc']} {key}"
        with self._lock:
            if f"{doc_key} {call}" in self._answered_early:
                # Its request was answered at an earlier test's end: the page has it already.
                return HeldRequest(event.get("method") or "GET", event.get("url") or "", _nothing, _nothing)
            queue = self._held.get(key)
            taken = self._taken_calls.setdefault(doc_key, set())
            index = call - sum(1 for done in taken if done < call)
            if not queue or index < 0 or index >= len(queue):
                return None
            taken.add(call)
            return queue.pop(index)

    def _take(self, event: Dict[str, Any]) -> Optional[HeldRequest]:
        deadline = time.monotonic() + REQUEST_WITHIN_S
        while True:
            held = self._held_now(event)
            if held is not None or time.monotonic() > deadline:
                return held
            time.sleep(_POLL_S)

    def _skip(self, event: Dict[str, Any], why: str) -> None:
        self.skipped.append(describe_event(event))
        self._test_skipped.append(describe_event(event))
        self._log.warning("ordered replay: skipped %s: %s", describe_event(event), why)
