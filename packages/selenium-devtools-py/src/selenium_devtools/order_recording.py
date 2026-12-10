"""Ordered recording (``record_order``): the page numbers the events it sees, and each command is placed among them.

Mirrors ``core/src/order-recording.ts`` and the WebdriverIO service's ``order-mark.ts``. The collector's own recorder
does the numbering; this module switches it on, reads where the page is before a command, and forwards what the page
numbered so the backend keeps it with a preserved attempt.
"""

from __future__ import annotations

import logging
import math
import os
from typing import Any, Callable, Dict, List, Optional

from ._contract import ORDER_MARK_EXPRESSION, RECORD_ORDER_GLOBAL
from .capture_calls import call_with_timeout
from .constants import ENV_RECORD_ORDER, LOGGER_NAME

_log = logging.getLogger(LOGGER_NAME)

_state = {"recording": False}

#: Selenium's commands on an open alert: a page script run first would meet the alert instead of the page.
ALERT_COMMANDS = frozenset({"w3cGetAlertText", "w3cAcceptAlert", "w3cDismissAlert", "w3cSetAlertValue"})


_TRUTHY = ("1", "true", "yes", "on")
#: The order mark's ceiling, where capture calls get one: core's driver-probe ceiling (``SNAPSHOT_DRIVER_PROBE_TIMEOUT_MS``).
ORDER_MARK_TIMEOUT_S = 4.0


def configure(enabled: Optional[bool] = None) -> None:
    """The run's ``record_order`` option, set before the collector source is read; None reads ``DEVTOOLS_RECORD_ORDER``."""
    if enabled is None:
        enabled = os.environ.get(ENV_RECORD_ORDER, "").strip().lower() in _TRUTHY
    _state["recording"] = enabled is True


def records_order() -> bool:
    return _state["recording"]


def order_recording_prelude() -> str:
    """The declaration put ahead of the collector source, byte for byte what shared's ``orderRecordingPrelude`` writes."""
    return f"var {RECORD_ORDER_GLOBAL} = true;\n"


def with_order_recording(source: str) -> str:
    """The collector source with its order recorder switched on ahead of it, when the run records order."""
    return order_recording_prelude() + source if records_order() else source


def marks_command(command: str) -> bool:
    """Whether a command can be placed: not one acting on an alert, which the page call would meet first."""
    return command not in ALERT_COMMANDS


def is_page_seq(value: Any) -> bool:
    """Whether a page call answered with a ``PageSeq``; mirrors shared ``isPageSeq`` (the page is untrusted input)."""
    if not isinstance(value, dict):
        return False
    doc, seq = value.get("doc"), value.get("seq")
    finite = isinstance(doc, (int, float)) and not isinstance(doc, bool) and math.isfinite(doc)
    whole = isinstance(seq, (int, float)) and not isinstance(seq, bool) and float(seq).is_integer() and seq >= 0
    return finite and whole


def read_order_mark(driver: Any, run_script: Callable[..., Any]) -> Optional[Dict[str, Any]]:
    """Where the page is in its event order before a command runs, or None when it cannot say. Bounded like the
    other pre-command probes: a tab whose driver never answers must not hold the command."""
    try:
        mark = call_with_timeout(
            driver, lambda _cancelled: run_script(ORDER_MARK_EXPRESSION), ORDER_MARK_TIMEOUT_S, None, "order mark"
        )
    except Exception as exc:  # noqa: BLE001, a page that cannot answer leaves the command unplaced, not failed
        _log.debug("order mark not read: %s", exc)
        return None
    return {"doc": mark["doc"], "seq": int(mark["seq"])} if is_page_seq(mark) else None


def order_events_of(trace_data: Any) -> List[Dict[str, Any]]:
    """The ``orderEvents`` of one collector drain; anything else normalizes to an empty list."""
    events = trace_data.get("orderEvents") if isinstance(trace_data, dict) else None
    return [event for event in events if isinstance(event, dict)] if isinstance(events, list) else []
