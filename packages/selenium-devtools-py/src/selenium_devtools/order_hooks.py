"""Where ordered recording and ordered replay meet the patched ``WebDriver.execute``.

A test's own command (one not polled inside a ``WebDriverWait``) first lets an ordered replay release what the
recording's page saw before it, then, in a ``record_order`` run, reads where the page now is so its row is placed in
the page's order. A poll inside a wait only lets the replay release what the page saw while the waited-on command ran.
"""

from __future__ import annotations

import logging
import weakref
from typing import Any, Callable, Dict, Optional

from . import network_replay
from .constants import EXECUTE_SCRIPT_COMMANDS, FIND_COMMANDS, LOGGER_NAME
from .order_recording import marks_command, read_order_mark, records_order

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


def _blocks_in_browser(driver: Any, command: str) -> bool:
    """A command that waits inside the browser for something the replay would release only after it."""
    if command == ASYNC_SCRIPT_COMMAND:
        return True
    try:
        return command in FIND_COMMANDS and _implicit_ms.get(driver, 0) > 0
    except TypeError:
        return False


def before_command(
    driver: Any, command: str, polled: bool, run_script: Callable[..., Any], has_page: bool
) -> Optional[Dict[str, Any]]:
    """Runs ahead of a command; returns its place in the page's order when the run records one. A command on an open
    alert runs no page call at all: a page script would meet the alert first, and dismiss it."""
    if not marks_command(command):
        return None
    ordered = network_replay.ordered_replay()
    if ordered is not None and ordered.follows(driver):
        try:
            if polled:
                ordered.while_waiting()
            else:
                ordered.before_command(command)
                if _blocks_in_browser(driver, command):
                    ordered.release_ready_in_window()
            if command in EXECUTE_SCRIPT_COMMANDS:
                # The test's script, polled in a wait or not, may wait on a request of its own, which no later command
                # can release while it runs.
                ordered.pass_through(True)
        except Exception as exc:  # noqa: BLE001, a replay that cannot follow must never break the test
            _log.warning("ordered replay: could not release events before %s (%s)", command, exc)
    if polled or not has_page or not records_order():
        return None
    return read_order_mark(driver, run_script)


def after_command(driver: Any, command: str) -> None:
    """The test's script ended: its page's requests wait for their turn again."""
    ordered = network_replay.ordered_replay()
    if ordered is not None and ordered.follows(driver) and command in EXECUTE_SCRIPT_COMMANDS:
        ordered.pass_through(False)
