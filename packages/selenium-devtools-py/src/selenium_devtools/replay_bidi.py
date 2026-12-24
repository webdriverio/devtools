"""The BiDi parameters a replayed rerun sends and reads; mirrors core/src/network-replay-bidi.ts."""

from __future__ import annotations

import json
import re
from typing import Any, Callable, Dict, List, Optional, Tuple

from .constants import SAME_HEADER
from .frames import network_row_id
from .replay_guard import replay_url_parts

# A BiDi string pattern unescapes `\` and refuses an unescaped `(`, `)`, `*`, `{` or `}`.
_PATTERN_SPECIALS = re.compile(r"[\\*(){}]")


def _escape_pattern(text: str) -> str:
    return _PATTERN_SPECIALS.sub(r"\\\g<0>", text)


def _pattern_of(url: str, exact: bool) -> Dict[str, Any]:
    """The pattern that holds ``url``: by its scheme, host, port and path (``replay_url_parts``, as ``replay_path_key``
    reads them), so a request whose query changes each run is held too, unless ``exact``. Mirrors core ``patternOf``."""
    parts = None if exact else replay_url_parts(url)
    if parts is None:
        return {"type": "string", "pattern": _escape_pattern(url)}
    pattern: Dict[str, Any] = {"type": "pattern", "protocol": parts["scheme"], "hostname": _escape_pattern(parts["host"])}
    if "port" in parts:
        pattern["port"] = parts["port"]
    pattern["pathname"] = _escape_pattern(parts["pathname"])
    return pattern


def add_intercept_params(urls: List[str], exact: Optional[Callable[[str], bool]] = None) -> Dict[str, Any]:
    """Holds each URL by its path, or whole where ``exact`` says so (a page load, or a path a page also loaded from).
    Without ``exact``, every URL is held whole."""
    patterns: Dict[str, Dict[str, Any]] = {}
    for url in urls:
        pattern = _pattern_of(url, True if exact is None else exact(url))
        patterns.setdefault(json.dumps(pattern, sort_keys=True), pattern)
    return {"phases": ["beforeRequestSent"], "urlPatterns": list(patterns.values())}


def header_list(response: Dict[str, Any]) -> List[Tuple[str, str]]:
    """A recorded response's headers, one entry for each value of a header that was sent more than once."""
    return [(name, value) for name, values in response["headers"].items() for value in values.split(SAME_HEADER)]


def provide_response_params(request_id: str, response: Dict[str, Any]) -> Dict[str, Any]:
    params: Dict[str, Any] = {
        "request": request_id,
        "statusCode": response["status"],
        "headers": [
            {"name": name, "value": {"type": "string", "value": value}}
            for name, value in header_list(response)
        ],
        "body": {"type": "string", "value": response["body"]},
    }
    if response.get("statusText"):
        params["reasonPhrase"] = response["statusText"]
    return params


def blocked_request_of(params: Any) -> Optional[Dict[str, Any]]:
    """A `network.beforeRequestSent` event's blocked request, or None for one no intercept holds."""
    if not isinstance(params, dict) or not params.get("isBlocked"):
        return None
    request = params.get("request") or {}
    if not request.get("request"):
        return None
    blocked = {
        "request": request["request"],
        "method": request.get("method") or "GET",
        "url": request.get("url") or "",
        "intercepts": params.get("intercepts") or [],
        "rowId": network_row_id(request["request"], params.get("redirectCount")),
    }
    # A page load or form submit: the command that started it waits for it, so no later turn can release it.
    if params.get("navigation"):
        blocked["navigation"] = True
    return blocked
