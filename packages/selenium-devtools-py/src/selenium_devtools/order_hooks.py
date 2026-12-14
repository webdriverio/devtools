"""Where ordered recording and ordered replay meet the patched ``WebDriver.execute``.

A test's own command (one not polled inside a ``WebDriverWait``) first lets an ordered replay release what the
recording's page saw before it, then, in a ``record_order`` run, reads where the page now is so its row is placed in
the page's order. A poll inside a wait only lets the replay release what the page saw while the waited-on command ran.
"""

from __future__ import annotations

import logging
import weakref
from typing import Any, Callable, Dict, List, NamedTuple, Optional

from . import network_replay
from .constants import EXECUTE_SCRIPT_COMMANDS, FIND_COMMANDS, LOGGER_NAME
from .order_recording import marks_command, read_order_mark, records_order
from .utils import now_ms

_log = logging.getLogger(LOGGER_NAME)

#: Each driver's implicit wait in ms, from its ``setTimeouts`` commands: a find under one blocks inside the browser.
_implicit_ms: "weakref.WeakKeyDictionary[Any, float]" = weakref.WeakKeyDictionary()


def note_timeouts(driver: Any, command: str, params: Any) -> None:
    """Keeps the implicit wait a ``setTimeouts`` command sets."""
    if command == "setTimeouts" and isinstance(params, dict) and isinstance(params.get("implicit"), (int, float)):
        try:
            _implicit_ms[driver] = params["implicit"]
        except TypeError:  # not weak-referenceable: its finds are treated as not waiting
            pass


#: The script command that waits in the page for its callback; a plain ``execute_script`` reads the page at its
#: recorded place and is left there.
ASYNC_SCRIPT_COMMAND = "w3cExecuteScriptAsync"


def _implicit_wait_ms(driver: Any) -> float:
    """The driver's implicit wait: the last ``setTimeouts`` one, else its session capabilities' ``timeouts.implicit``."""
    try:
        if driver in _implicit_ms:
            return _implicit_ms[driver]
    except TypeError:
        pass
    capabilities = getattr(driver, "capabilities", None)
    timeouts = capabilities.get("timeouts") if isinstance(capabilities, dict) else None
    implicit = timeouts.get("implicit") if isinstance(timeouts, dict) else None
    return implicit if isinstance(implicit, (int, float)) else 0


def _blocks_in_browser(driver: Any, command: str) -> bool:
    """A command that waits inside the browser for something the replay would release only after it."""
    if command == ASYNC_SCRIPT_COMMAND:
        return True
    return command in FIND_COMMANDS and _implicit_wait_ms(driver) > 0


class Place(NamedTuple):
    """Where a command starts: its place in its page's recorded order (None when not recorded) and its row's start."""

    page_seq: Optional[Dict[str, Any]]
    at: int


def before_command(
    driver: Any, command: str, polled: bool, run_script: Callable[..., Any], has_page: bool
) -> Place:
    """Runs ahead of a command. In an ordered replay the command is placed once what preceded it is released, before
    what came between its place and its input or what it waited on, as core's ``placeCommand`` does: its row starts
    there and, in a ``record_order`` run, its mark is read there. A command on an open alert runs no page call at all:
    a page script would meet the alert first, and dismiss it."""
    placed: List[Place] = []

    def at_place() -> None:
        reads = not polled and has_page and records_order() and marks_command(command)
        placed.append(Place(read_order_mark(driver, run_script) if reads else None, now_ms()))

    ordered = network_replay.ordered_replay()
    if marks_command(command) and ordered is not None and ordered.follows(driver):
        try:
            if polled:
                ordered.while_waiting()
            else:
                ordered.before_command(command, at_place)
                if _blocks_in_browser(driver, command):
                    ordered.release_ready_in_window()
            if command in EXECUTE_SCRIPT_COMMANDS:
                # The test's script, polled in a wait or not, may wait on a request of its own, which no later command
                # can release while it runs.
                ordered.pass_through(True)
        except Exception as exc:  # noqa: BLE001, a replay that cannot follow must never break the test
            _log.warning("ordered replay: could not release events before %s (%s)", command, exc)
    if not placed:
        # No ordered replay, or a command its recording did not place.
        at_place()
    return placed[0]


def after_command(
    driver: Any, command: str, polled: bool, run_script: Callable[..., Any], has_page: bool
) -> Optional[Dict[str, Any]]:
    """After a command. The test's script ended: its page's requests wait for their turn again. A command that waited
    on the page (an async script, a find under an implicit wait) returns where the page then was, in a ``record_order``
    run, so its replay releases only what the page saw while it ran (``pageSeqEnd``)."""
    ordered = network_replay.ordered_replay()
    if ordered is not None and ordered.follows(driver) and command in EXECUTE_SCRIPT_COMMANDS:
        ordered.pass_through(False)
    if polled or not has_page or not records_order() or not _blocks_in_browser(driver, command):
        return None
    return read_order_mark(driver, run_script)


def wait_ended(driver: Any, run_script: Callable[..., Any], has_page: bool) -> Optional[Dict[str, Any]]:
    """A placed top-level wait returned: where the page then was, in a ``record_order`` run (``pageSeqEnd``)."""
    return read_order_mark(driver, run_script) if has_page and records_order() else None
