"""Follow-up drains while the collector holds trace data a full reply could not carry.

Mirrors shared `heldTraceItems` and `mergeDrainPayloads` (packages/shared/src/collector.ts),
held equal by the `drainRounds` section of packages/shared/mirror-vectors.json.
"""

from __future__ import annotations

import logging
from typing import Any, Callable, Dict

from ._contract import MAX_TRACE_DRAIN_ROUNDS
from .constants import LOGGER_NAME

_log = logging.getLogger(f"{LOGGER_NAME}.drain_rounds")


def held_trace_items(payload: Any) -> int:
    """How many trace items a drain reports still held; anything but a positive count means none."""
    if not isinstance(payload, dict):
        return 0
    held = payload.get("pendingTraceData")
    if isinstance(held, bool):
        return 0
    if isinstance(held, float) and held.is_integer():
        held = int(held)
    return held if isinstance(held, int) and held > 0 else 0


def merge_drain_payloads(earlier: Dict[str, Any], later: Dict[str, Any]) -> Dict[str, Any]:
    """A follow-up drain folded into the replies before it: lists are joined in order, any other field is the latest reply's."""
    merged = dict(earlier)
    for key, value in later.items():
        before = merged.get(key)
        merged[key] = before + value if isinstance(before, list) and isinstance(value, list) else value
    return merged


def drain_held(payload: Any, drain: Callable[[], Any]) -> Any:
    """Drain again while trace data is held, and return the replies as one payload."""
    merged = payload
    held = held_trace_items(payload)
    for _ in range(MAX_TRACE_DRAIN_ROUNDS):
        if held == 0:
            return merged
        nxt = drain()
        if not isinstance(nxt, dict):
            return merged
        merged = merge_drain_payloads(merged, nxt)
        held = held_trace_items(nxt)
    if held > 0:
        _log.warning(
            "The page still holds %d trace items after %d follow-up reads; they are read with the next drain",
            held,
            MAX_TRACE_DRAIN_ROUNDS,
        )
    return merged
