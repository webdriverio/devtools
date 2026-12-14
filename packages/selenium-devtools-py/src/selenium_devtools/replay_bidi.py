"""The BiDi parameters a replayed rerun sends and reads, and the page guard's preload; mirrors
core/src/network-replay-bidi.ts and shared/src/replay-guard.ts."""

from __future__ import annotations

import json
import re
from typing import Any, Callable, Dict, List, Optional
from urllib.parse import urlsplit

from ._contract import REPLAY_GUARD_GLOBAL
from .frames import network_row_id
from .ordered_replay import replay_path_key

# A BiDi string pattern unescapes `\` and refuses an unescaped `(`, `)`, `*`, `{` or `}`.
_PATTERN_SPECIALS = re.compile(r"[\\*(){}]")


def _escape_pattern(text: str) -> str:
    return _PATTERN_SPECIALS.sub(r"\\\g<0>", text)


def _pattern_of(url: str, exact: bool) -> Dict[str, Any]:
    """The pattern that holds ``url``: by its path, so a request whose query changes each run is held too, unless
    ``exact``. Mirrors core ``patternOf``."""
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError:
        parts, port = None, None
    if exact or parts is None or parts.scheme not in ("http", "https") or not parts.hostname or ":" in parts.hostname:
        return {"type": "string", "pattern": _escape_pattern(url)}
    pattern: Dict[str, Any] = {"type": "pattern", "protocol": parts.scheme, "hostname": _escape_pattern(parts.hostname)}
    if port is not None and port != {"http": 80, "https": 443}[parts.scheme]:
        pattern["port"] = str(port)
    pattern["pathname"] = _escape_pattern(parts.path or "/")
    return pattern


def add_intercept_params(urls: List[str], exact: Optional[Callable[[str], bool]] = None) -> Dict[str, Any]:
    """Holds each URL by its path, or whole where ``exact`` says so (a page load, or a path a page also loaded from).
    Without ``exact``, every URL is held whole."""
    patterns: Dict[str, Dict[str, Any]] = {}
    for url in urls:
        pattern = _pattern_of(url, True if exact is None else exact(url))
        patterns.setdefault(json.dumps(pattern, sort_keys=True), pattern)
    return {"phases": ["beforeRequestSent"], "urlPatterns": list(patterns.values())}


def replay_guard_of(requests: List[Dict[str, Any]]) -> List[str]:
    """The paths a page's guard knows: every recorded request's ``replay_path_key``, its hooks' included."""
    return list(dict.fromkeys(replay_path_key(r["method"], r["url"]) for r in requests))


def replay_guard_preload(paths: List[str]) -> str:
    """The guard's preload for the top frame; mirrors shared ``replayGuardPreload``."""
    guard = json.dumps({"paths": paths}, separators=(",", ":"), ensure_ascii=False)
    return f"() => {{ if (window === window.top) {{ window.{REPLAY_GUARD_GLOBAL} = {guard} }} }}"


def provide_response_params(request_id: str, response: Dict[str, Any]) -> Dict[str, Any]:
    params: Dict[str, Any] = {
        "request": request_id,
        "statusCode": response["status"],
        "headers": [
            {"name": name, "value": {"type": "string", "value": value}}
            for name, value in response["headers"].items()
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
