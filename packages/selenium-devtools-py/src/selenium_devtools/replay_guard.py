"""What a replay knows a request by, and its guard against requests the recording does not have; mirrors
shared/src/replay-guard.ts."""

from __future__ import annotations

import json
import re
from typing import Any, Dict, List, Optional
from urllib.parse import urlsplit

from ._contract import REPLAY_BLOCKED_SHOWN, REPLAY_GUARD_GLOBAL
from .constants import DEFAULT_PORTS
from .network_twins import browser_url


def without_fragment(url: str) -> str:
    """A URL as a browser sends it: without its fragment."""
    return url.split("#")[0]


def replay_request_key(method: str, url: str) -> str:
    """A request's identity in a replay; mirrors shared ``replayRequestKey``."""
    return f"{method.upper()} {without_fragment(url)}"


def replay_url_parts(url: str) -> Optional[Dict[str, str]]:
    """An http(s) URL's scheme, host, port and path as a browser serializes them (host lower-cased, an IPv6 host
    bracketed, a default port dropped, dot segments resolved, unsafe characters percent-encoded); None for any other
    URL. Mirrors shared ``replayUrlParts``."""
    try:
        scheme = urlsplit(url).scheme.lower()
    except ValueError:
        return None
    if scheme not in DEFAULT_PORTS:
        return None
    normalized = browser_url(url, url)
    if normalized is None:
        return None
    parts = urlsplit(normalized)
    hostport = parts.netloc.rsplit("@", 1)[-1]
    if hostport.startswith("["):
        end = hostport.index("]") + 1
        host, port = hostport[:end], hostport[end + 1 :]
    else:
        host, _, port = hostport.partition(":")
    found: Dict[str, str] = {"scheme": scheme, "host": host, "pathname": parts.path or "/"}
    if port:
        found["port"] = port
    return found


def replay_path_key(method: str, url: str) -> str:
    """A request's method, origin and path, without its query or fragment; mirrors shared ``replayPathKey``."""
    upper = method.upper()
    parts = replay_url_parts(url)
    if parts is None:
        return f"{upper} {without_fragment(url)}"
    port = f":{parts['port']}" if "port" in parts else ""
    return f"{upper} {parts['scheme']}://{parts['host']}{port}{parts['pathname']}"


def replay_request_label(method: str, url: str) -> str:
    """How a blocked request is named in a run's note; mirrors shared ``replayRequestLabel``."""
    return f"{method.upper()} {url}"


def replay_blocked_note(blocked: List[str]) -> str:
    """The end-of-run note for what a replay blocked; mirrors shared ``replayBlockedNote``."""
    shown = ", ".join(blocked[:REPLAY_BLOCKED_SHOWN])
    more = f" and {len(blocked) - REPLAY_BLOCKED_SHOWN} more" if len(blocked) > REPLAY_BLOCKED_SHOWN else ""
    return f"replay: blocked {len(blocked)} request(s) the recording does not have: {shown}{more}"


# Written as escapes in the preload, so no recorded URL can end the literal or the script it sits in.
_SCRIPT_UNSAFE = re.compile("[<>/\u2028\u2029]")


def replay_guard_preload(guard: Dict[str, List[str]]) -> str:
    """The guard's preload for the top frame; mirrors shared ``replayGuardPreload``."""
    text = _SCRIPT_UNSAFE.sub(
        lambda found: f"\\u{ord(found.group()):04x}",
        json.dumps(guard, separators=(",", ":"), ensure_ascii=False),
    )
    return f"() => {{ if (window === window.top) {{ window.{REPLAY_GUARD_GLOBAL} = {text} }} }}"


def replay_guard_of(recording: Dict[str, Any]) -> Dict[str, List[str]]:
    """The guard a recording gives the page: every path it requested, its hooks' included; the responses stand for a
    request list a backend did not send, and an empty list is a recording that made none. Mirrors shared
    ``replayGuardOf``."""
    requests = recording.get("requests")
    if requests is None:
        requests = recording.get("responses") or []
    return {"paths": list(dict.fromkeys(replay_path_key(r["method"], r["url"]) for r in requests))}
