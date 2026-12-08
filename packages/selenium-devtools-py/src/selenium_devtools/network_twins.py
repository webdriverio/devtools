"""One BiDi row per page fetch/XHR, carrying the bodies only the page's patch reads; mirrors shared/src/network-twins.ts."""

from __future__ import annotations

import re
from contextlib import nullcontext
from typing import Any, Callable, Dict, Iterable, List, Optional, Tuple
from urllib.parse import quote, urljoin, urlsplit, urlunsplit

from .capturer import SessionCapturer
from .frames import network_request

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


# What a browser's URL parser leaves unescaped in a path, and in an http(s) query (which escapes ' too).
_PATH_SAFE = "!$%&'()*+,-./:;=@[\\]^_|~"
_QUERY_SAFE = "!$%&()*+,-./:;=?@[\\]^_`{|}~"
_DEFAULT_PORTS = {"http": 80, "https": 443}
# The statuses fetch and XHR follow; a 300, 304 or 305 with a Location is answered, not followed.
_FOLLOWED_REDIRECTS = (301, 302, 303, 307, 308)


def _dots(segment: str) -> str:
    """A segment as a browser reads it for dot removal, where %2e (any case) is a dot."""
    return segment.lower().replace("%2e", ".")


def _without_dot_segments(path: str) -> str:
    kept: List[str] = []
    segments = path.split("/")
    for segment in segments:
        if _dots(segment) == "..":
            if len(kept) > 1:
                kept.pop()
        elif _dots(segment) != ".":
            kept.append(segment)
    if _dots(segments[-1]) in (".", ".."):
        kept.append("")
    return "/".join(kept) or "/"


def _host(hostname: str) -> str:
    if ":" in hostname:
        return f"[{hostname}]"
    try:
        return hostname.encode("idna").decode("ascii")
    except UnicodeError:
        return hostname.lower()


def _slashes_as_written(location: str) -> str:
    """An http(s) URL reads a backslash before its query as a slash."""
    scheme = _SCHEME.match(location)
    if scheme and scheme.group(0).lower() not in ("http:", "https:"):
        return location
    cut = min((at for at in (location.find("?"), location.find("#")) if at != -1), default=len(location))
    return location[:cut].replace("\\", "/") + location[cut:]


def browser_url(location: str, base: str) -> Optional[str]:
    """``location`` resolved against ``base`` as a browser writes the URL it requests, without its fragment; None unless absolute."""
    location = _slashes_as_written(location)
    try:
        parts = urlsplit(urljoin(base, location).split("#", 1)[0])
        port = parts.port
        hostname = parts.hostname
    except ValueError:
        return None
    if not parts.scheme or not hostname:
        return None
    scheme = parts.scheme.lower()
    netloc = _host(hostname)
    if port is not None and port != _DEFAULT_PORTS.get(scheme):
        netloc = f"{netloc}:{port}"
    if "@" in parts.netloc:
        netloc = f"{parts.netloc.rsplit('@', 1)[0]}@{netloc}"
    path = quote(_without_dot_segments(parts.path or "/"), safe=_PATH_SAFE)
    query = quote(parts.query, safe=_QUERY_SAFE)
    # urljoin drops a query left empty, which the browser keeps.
    empty_query = not query and location.split("#", 1)[0].endswith("?")
    return urlunsplit((scheme, netloc, path, query, "")) + ("?" if empty_query else "")


def redirect_target(row: Dict[str, Any]) -> Optional[str]:
    """Where a followed redirect's Location sends the browser next, absolute and without its fragment; None for any other row."""
    status = row.get("status")
    if isinstance(status, bool) or status not in _FOLLOWED_REDIRECTS:
        return None
    headers = row.get("responseHeaders") or {}
    location = next((value for name, value in headers.items() if name.lower() == "location"), None)
    if not location:
        return None
    return browser_url(location, row.get("url") or "")


def network_row_start(row: Dict[str, Any]) -> Any:
    """When a row started: the browser's clock for a driver row, the epoch timestamp otherwise."""
    return row["wallTime"] if row.get("wallTime") is not None else row.get("timestamp") or 0


def redirect_answered_at(row: Dict[str, Any]) -> Any:
    """When a redirect was answered, on the same clock as its start; its next hop is sent right after."""
    start_time = row.get("startTime") or 0
    end_time = row.get("endTime") if row.get("endTime") is not None else start_time
    return network_row_start(row) + max(0, end_time - start_time)


def redirect_keeps_body(row: Dict[str, Any]) -> bool:
    """Whether the next hop re-sends this redirected request's body: fetch turns a POST answered 301/302, and anything answered 303, into a bodiless GET, and keeps the method and body otherwise."""
    status = row.get("status")
    post = str(row.get("method") or "").upper() == "POST"
    return status in (307, 308) or (status in (301, 302) and not post)


def is_redirect_hop(from_row: Dict[str, Any], next_row: Dict[str, Any]) -> bool:
    """Whether ``next_row`` is the request sent on ``from_row``'s redirect: its Location's URL, started after it and within the tolerance of its answer."""
    start = network_row_start(next_row)
    return (
        next_row.get("url") == redirect_target(from_row)
        and start >= network_row_start(from_row)
        and start - redirect_answered_at(from_row) <= NETWORK_TWIN_TOLERANCE_MS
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


def finalized_frame(stats: Dict[str, Any], row_id: str) -> Optional[Dict[str, Any]]:
    """A finalized BiDi row's kwargs, as ``remember_finalized`` kept them."""
    return stats.get("recent", {}).get(row_id)


def remember_finalized(stats: Dict[str, Any], kwargs: Dict[str, Any]) -> None:
    """Keep a finalized BiDi row's kwargs, so a drain after its response can still fold into it."""
    _remember(stats.setdefault("recent", {}), kwargs["request_id"], kwargs)


def _unpaired(stats: Dict[str, Any]) -> Iterable[Tuple[Dict[str, Any], Dict[str, Any]]]:
    paired = stats.get("paired", {})
    for store in (stats.get("pending", {}), stats.get("recent", {})):
        for request_id, kwargs in store.items():
            if request_id not in paired:
                yield kwargs, network_request(**kwargs)


def _nearest(
    candidates: Iterable[Tuple[Dict[str, Any], Dict[str, Any]]],
    start: Any,
    matches: Callable[[Dict[str, Any]], bool],
    key: Callable[[Dict[str, Any]], Any] = network_row_start,
) -> Optional[Dict[str, Any]]:
    """Of the frames whose row matches, the one whose ``key`` time is nearest ``start``."""
    best: Optional[Dict[str, Any]] = None
    gap = float("inf")
    for kwargs, row in candidates:
        delta = abs(key(row) - start)
        if delta < gap and matches(row):
            best, gap = kwargs, delta
    return best


def _nearest_twin(stats: Dict[str, Any], page: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    return _nearest(_unpaired(stats), page.get("timestamp") or 0, lambda row: is_network_twin(page, row))


def _passes_to(stats: Dict[str, Any], holder: Dict[str, Any], row: Dict[str, Any]) -> Optional[str]:
    """Where a redirect with a body to pass on sends its next hop: its response body, or the request body the redirect re-sends."""
    carries = "response_body" in holder or ("request_body" in holder and redirect_keeps_body(row))
    if not carries or holder["request_id"] in stats.get("passed_on", {}):
        return None
    return redirect_target(row)


def pass_response_body(stats: Dict[str, Any], holder: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Passes a folded call's bodies down the redirect chain to each hop already seen; the rows it changed, holder first.

    A redirected call is one page row but a BiDi row per hop: the hop it was sent as keeps the request body (and a
    redirect that re-sends it gives it to its next hop too), and the hop that answered it, at the end of the chain,
    takes the response body. A hop not seen yet is awaited.
    """
    changed: List[Dict[str, Any]] = []
    awaiting = stats.setdefault("awaiting_hop", {})
    while True:
        row = network_request(**holder)
        target = _passes_to(stats, holder, row)
        if target is None:
            break
        hop = _nearest(_unpaired(stats), redirect_answered_at(row), lambda candidate: is_redirect_hop(row, candidate))
        if hop is None:
            _remember(awaiting, holder["request_id"], (holder, target))
            break
        awaiting.pop(holder["request_id"], None)
        _remember(stats.setdefault("passed_on", {}), holder["request_id"], True)
        if "response_body" in holder:
            hop["response_body"] = holder.pop("response_body")
        if redirect_keeps_body(row) and "request_body" in holder:
            hop["request_body"] = holder["request_body"]
        _remember(stats.setdefault("paired", {}), hop["request_id"], True)
        changed.extend([holder, hop] if not changed else [hop])
        holder = hop
    return changed


def _awaiting_holder(stats: Dict[str, Any], hop: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Of the redirects waiting on this hop's URL, the one answered nearest its start; ones past the tolerance stop waiting."""
    awaiting = stats.get("awaiting_hop", {})
    start = network_row_start(hop)
    waiting = []
    for request_id, (holder, target) in list(awaiting.items()):
        row = network_request(**holder)
        if start - redirect_answered_at(row) > NETWORK_TWIN_TOLERANCE_MS:
            awaiting.pop(request_id, None)
        elif target == hop["url"]:
            waiting.append((holder, row))
    return _nearest(waiting, start, lambda row: is_redirect_hop(row, hop), key=redirect_answered_at)


def send_request_sent(stats: Dict[str, Any], capturer: SessionCapturer, kwargs: Dict[str, Any]) -> None:
    """A request's pending frame; a folded redirect waiting on its URL hands it the bodies first."""
    holder = _awaiting_holder(stats, network_request(**kwargs))
    earlier = [] if holder is None else [row for row in pass_response_body(stats, holder) if row is not kwargs]
    capturer.capture_network(**kwargs)
    for row in earlier:
        capturer.capture_network(**row)


def fold_page_bodies(
    stats: Optional[Dict[str, Any]], capturer: SessionCapturer, page_rows: List[Dict[str, Any]]
) -> int:
    """Re-send each page fetch/XHR's BiDi row with the page's bodies; a page row with no BiDi row is dropped."""
    if not stats:
        return 0
    folded = 0
    # Under BiDi's lock, as its handlers send: a copy sent after the response frame would replace it with the pending row.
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
            for row in pass_response_body(stats, twin) or [twin]:
                capturer.capture_network(**row)
            folded += 1
    return folded
