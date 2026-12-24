"""Encodes recordings beside the tests, one at a time: a `driver.quit()` that waited for its video took a second."""

from __future__ import annotations

from concurrent.futures import Future, ThreadPoolExecutor, wait
from typing import Callable, List

_worker = ThreadPoolExecutor(max_workers=1, thread_name_prefix="devtools-encode")
_queued: List[Future] = []


def add(encode: Callable[[], None]) -> None:
    """Run `encode` on the worker, or here when the interpreter is already ending."""
    try:
        _queued.append(_worker.submit(encode))
    except RuntimeError:
        encode()


def finish() -> None:
    """Wait for every recording added so far. Before the transport closes, which their messages need."""
    wait(_queued)
    _queued.clear()
