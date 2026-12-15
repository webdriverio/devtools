"""The requests a replay kept from the server; mirrors core/src/replay-blocked.ts."""

from __future__ import annotations

import threading
from typing import Any, Dict, List

from ._contract import REPLAY_MAX_BLOCKED


class BlockedRequests:
    """The requests a replay kept from the server, refused in the page or failed at the intercept, as "METHOD url": the
    whole run's, for its end note, and those since the last report, for the running test's. Each list keeps its first
    ``REPLAY_MAX_BLOCKED``. Mirrors core ``BlockedRequests``."""

    def __init__(self) -> None:
        self._all: List[str] = []
        self._since_report: List[str] = []
        # The intercept notes from Selenium's event threads, the drain from the test's.
        self._lock = threading.Lock()

    def note(self, requests: Any) -> None:
        """Notes what a drain (``replayBlocked``) or the intercept reports; anything but a string is not a request."""
        if not isinstance(requests, list):
            return
        with self._lock:
            for request in requests:
                if not isinstance(request, str):
                    continue
                for kept in (self._all, self._since_report):
                    if len(kept) < REPLAY_MAX_BLOCKED:
                        kept.append(request)

    def all(self) -> List[str]:
        """Every request blocked so far in the run."""
        with self._lock:
            return list(self._all)

    def take(self) -> Dict[str, List[str]]:
        """The report's part: the requests blocked since the last report, which start afresh; empty when none were."""
        with self._lock:
            blocked, self._since_report = self._since_report, []
        return {"blocked": blocked} if blocked else {}
