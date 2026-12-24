"""A command's row screenshot, taken over BiDi beside the test; mirrors core's page-shots and bidi-shots.

Only the BiDi socket is used off the test's thread: selenium numbers and sends its messages under locks, while the
session's HTTP connection belongs to the test. A command that can change the page drops the shots not taken yet, or waits
for those worth it (``keeps_shot``), so none shows a later page.
"""

from __future__ import annotations

import logging
import threading
from typing import Any, Callable, Dict, Optional

from . import bidi, page_bodies
from .capture_calls import has_popup_bidi_hang, is_appium
from .constants import (
    LOGGER_NAME,
    NAVIGATION_COMMANDS,
    ROW_SHOT_PAUSE_S,
    ROW_SHOT_TIMEOUT_S,
    ROW_SHOT_WORTH_WAITING_MS,
)
from .types import CommandLog

_log = logging.getLogger(f"{LOGGER_NAME}.shots")


def keeps_shot(command: str, took_ms: float) -> bool:
    """Whether the next command waits for this one's screenshot: after a page load, so each page has a picture, and
    after a command that took long itself, which hides the two frames a screenshot takes."""
    return command in NAVIGATION_COMMANDS or took_ms >= ROW_SHOT_WORTH_WAITING_MS


class RowShots:
    """One shot at a time, begun once the test pauses; the rows that ask meanwhile share it. Every field is read and set under ``lock``."""

    def __init__(self, take: Callable[[str], Optional[str]], land: Callable[[CommandLog, str], None]) -> None:
        self._take = take
        self._land = land
        self.lock = threading.RLock()
        self._changed = threading.Condition(self.lock)
        self._due: Dict[int, CommandLog] = {}
        self._taking: Dict[int, CommandLog] = {}
        self._window = ""
        self._keep_due = self._keep_taking = False
        self._working = False
        self._worked = False
        # A count, not a flag: selenium runs each event's callback on a thread of its own, so a close can come first.
        self._dialogs = 0
        #: False once the browser refused its first shot or left one unanswered: the classic call takes over.
        self.usable = True

    def request(self, row: CommandLog, window: str, keep: bool = False) -> None:
        """The page as it is now, for ``row``. None is taken while a dialog is open: it would be answered only once the
        dialog closed, with a later page."""
        with self.lock:
            if self._dialogs > 0:
                return
            self._due[row["id"]] = row
            self._window = window
            if keep:
                self._keep_due = True
                self._changed.notify_all()
            if self._working:
                return
            self._working = True
        threading.Thread(target=self._run, name="devtools-row-shots", daemon=True).start()

    def replaced(self, row: CommandLog) -> CommandLog:
        """A wait's repeated poll sent ``row`` over an earlier one that may still wait for its shot. Call it holding
        ``lock`` since before the send, or the late shot would put the earlier row back."""
        for waiting in (self._due, self._taking):
            if row["id"] in waiting:
                waiting[row["id"]] = row
        return row

    def before_change(self) -> None:
        """Before a command that can change the page: drops the shots nobody asked to keep and waits for the others."""
        with self.lock:
            if self._keep_due and self._due:
                pass
            elif self._keep_taking and self._taking:
                self._due.clear()
            else:
                self._forget()
                return
        self.settle()

    def settle(self, timeout: float = ROW_SHOT_TIMEOUT_S) -> None:
        """Wait until every row asked for has its shot, before the page changes or the session ends."""
        with self._changed:
            self._keep_due = bool(self._due)
            self._changed.notify_all()
            if not self._changed.wait_for(lambda: not (self._due or self._taking), timeout):
                _log.info("screenshots beside the test went unanswered; taking them in its way from here on")
                self.usable = False
                self._forget()

    def dialog_opened(self, _event: Any) -> None:
        with self._changed:
            self._dialogs += 1
            self._forget()

    def dialog_closed(self, _event: Any) -> None:
        with self.lock:
            self._dialogs -= 1

    def _forget(self) -> None:
        self._due.clear()
        self._taking.clear()
        self._keep_due = self._keep_taking = False
        self._changed.notify_all()

    def _picture(self, window: str) -> Optional[str]:
        # Refused most often because the last command's page load replaced the page under it: once more shows the new one.
        for _ in range(2):
            try:
                return self._take(window)
            except Exception as exc:  # noqa: BLE001, a row without a picture, not a failed run
                _log.debug("row screenshot failed: %s", exc)
        return None

    def _run(self) -> None:
        while True:
            with self._changed:
                self._changed.wait_for(lambda: self._keep_due or not self._due, ROW_SHOT_PAUSE_S)
                if not self._due:
                    self._working = False
                    return
                self._taking, self._due = self._due, {}
                self._keep_taking, self._keep_due = self._keep_due, False
                window = self._window
            shot = self._picture(window)
            with self._changed:
                self._worked = self._worked or bool(shot)
                self.usable = self.usable and self._worked
                rows, self._taking = self._taking, {}
                for row in rows.values() if shot else ():
                    self._land(row, shot)
                self._changed.notify_all()


def start(driver: Any, land: Callable[[CommandLog, str], None]) -> Optional[RowShots]:
    """The session's shots, or None where only the classic call works: no BiDi, an Appium session, or a Chrome that
    leaves BiDi calls to popups unanswered. Call it after the BiDi attach, which opens the socket."""
    capabilities = getattr(driver, "caps", None)
    if not bidi.bidi_enabled(driver) or is_appium(capabilities) or has_popup_bidi_hang(capabilities):
        return None
    network = driver.network

    def take(window: str) -> Optional[str]:
        result = page_bodies.execute(network, "browsingContext.captureScreenshot", {"context": window})
        return (result or {}).get("data")

    shots = RowShots(take, land)
    if not bidi.watch_dialogs(driver, shots.dialog_opened, shots.dialog_closed):
        return None
    _settle_before_close(network._conn, shots)
    return shots


def _settle_before_close(connection: Any, shots: RowShots) -> None:
    """``driver.quit()`` closes the socket before it sends the quit command, the first thing the command hook sees."""
    close = connection.close

    def settle_then_close() -> None:
        shots.settle()
        close()

    connection.close = settle_then_close
