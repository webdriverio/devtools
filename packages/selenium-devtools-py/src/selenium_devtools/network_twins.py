"""One BiDi row per page fetch/XHR, carrying the bodies only the page's patch reads; mirrors shared/src/network-twins.ts."""

from __future__ import annotations

import re
from contextlib import nullcontext
from typing import Any, Dict, Iterable, List, Optional, Tuple

from .capturer import SessionCapturer

NETWORK_TWIN_TOLERANCE_MS = 1000
# Bounds each map; a pair is decided within a second of its start, so old entries are never matched again.
MAX_TRACKED_TWINS = 2000

_SCHEME = re.compile(r"^[a-z][a-z\d+.-]*:", re.IGNORECASE)
_ORIGIN = re.compile(r"^[a-z][a-z\d+.-]*://[^/?#]*", re.IGNORECASE)


def is_driver_network_row(row: Dict[str, Any]) -> bool:
    return row.get("wallTime") is not None


def is_page_call_row(row: Dict[str, Any]) -> bool:
    return (
        row.get("wallTime") is None
        and row.get("source") is None
        and row.get("type") in ("fetch", "xhr")
    )


def same_request_url(page_url: str, driver_url: str) -> bool:
    """The patch keeps a fetch URL as written, so it is matched against the browser's absolute URL by the form it was written in."""
    page = page_url.split("#", 1)[0]
    if _SCHEME.match(page):
        return page == driver_url
    if page.startswith("//"):
        return _SCHEME.sub("", driver_url, count=1) == page
    path = _ORIGIN.sub("", driver_url, count=1)
    if page.startswith("/"):
        return path == page
    tail = page[2:] if page.startswith("./") else page
    return len(tail) > 0 and path.endswith("/" + tail)


def is_network_twin(page: Dict[str, Any], driver: Dict[str, Any]) -> bool:
    return (
        is_page_call_row(page)
        and is_driver_network_row(driver)
        and page.get("method") == driver.get("method")
        and same_request_url(page.get("url") or "", driver.get("url") or "")
        and abs((driver.get("wallTime") or 0) - (page.get("timestamp") or 0))
        <= NETWORK_TWIN_TOLERANCE_MS
    )


def page_call_bodies(row: Dict[str, Any]) -> Dict[str, Any]:
    """The page row's bodies as network-frame kwargs."""
    bodies: Dict[str, Any] = {}
    if row.get("requestBody") is not None:
        bodies["request_body"] = row["requestBody"]
    if row.get("responseBody") is not None:
        bodies["response_body"] = row["responseBody"]
    return bodies


def _remember(store: Dict[str, Any], key: str, value: Any) -> None:
    store[key] = value
    if len(store) > MAX_TRACKED_TWINS:
        store.pop(next(iter(store)))


def remember_finalized(stats: Dict[str, Any], kwargs: Dict[str, Any]) -> None:
    """Keep a finalized BiDi row's kwargs, so a drain after its response can still fold into it."""
    _remember(stats.setdefault("recent", {}), kwargs["request_id"], kwargs)


def _driver_shape(kwargs: Dict[str, Any]) -> Dict[str, Any]:
    return {"url": kwargs.get("url"), "method": kwargs.get("method"), "wallTime": kwargs.get("wall_time")}


def _unpaired(stats: Dict[str, Any]) -> Iterable[Tuple[Dict[str, Any], Dict[str, Any]]]:
    paired = stats.get("paired", {})
    for store in (stats.get("pending", {}), stats.get("recent", {})):
        for request_id, kwargs in store.items():
            if request_id not in paired:
                yield kwargs, _driver_shape(kwargs)


def _nearest_twin(stats: Dict[str, Any], page: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    best: Optional[Dict[str, Any]] = None
    gap = float("inf")
    for kwargs, shape in _unpaired(stats):
        delta = abs((shape["wallTime"] or 0) - (page.get("timestamp") or 0))
        if delta < gap and is_network_twin(page, shape):
            best, gap = kwargs, delta
    return best


def fold_page_bodies(
    stats: Optional[Dict[str, Any]], capturer: SessionCapturer, page_rows: List[Dict[str, Any]]
) -> int:
    """Re-send each page fetch/XHR's BiDi row with the page's bodies; a page row with no BiDi row is dropped."""
    if not stats:
        return 0
    folded: List[Dict[str, Any]] = []
    # A pending row's kwargs are what its response frame is built from, so they change under BiDi's lock.
    with stats.get("order") or nullcontext():
        paired: Dict[str, bool] = stats.setdefault("paired", {})
        for page in page_rows:
            if not is_page_call_row(page):
                continue
            twin = _nearest_twin(stats, page)
            if twin is None:
                continue
            twin.update(page_call_bodies(page))
            _remember(paired, twin["request_id"], True)
            folded.append(dict(twin))
    for kwargs in folded:
        capturer.capture_network(**kwargs)
    return len(folded)
