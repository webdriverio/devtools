"""Chrome's and Edge's page loads in a replayed rerun, held over the browser's own DevTools address; mirrors
core/src/page-load-intercept.ts.

ChromeDriver runs a BiDi command only once a running classic one returns, and a click that loads a page waits for it, so a
page load held over BiDi is never answered. The browser's own socket has no such queue.
"""

from __future__ import annotations

import base64
import re
import threading
from typing import Any, Callable, Dict, List

from .bidi import RawEvent
from .capture_calls import BIDI_SETUP_TIMEOUT_S
from .cdp_screencast import _close_in_background, _command, _open_connection, cdp_endpoint
from .frames import network_row_id
from .replay_bidi import header_list

_PAUSED_EVENT = RawEvent("Fetch.requestPaused")
_PATTERN_SPECIALS = re.compile(r"[*?\\]")


class PageLoadIntercept:
    """Holds the documents at ``urls`` and nothing else, for every tab; closing it lets every page load through again."""

    def __init__(self, driver: Any, urls: List[str], listener: Callable[[Dict[str, Any]], None]) -> None:
        endpoint = cdp_endpoint(driver)
        if endpoint is None:
            raise RuntimeError("the browser gives no DevTools address")
        self._connection = _open_connection(
            endpoint,
            getattr(getattr(driver, "command_executor", None), "client_config", None),
            BIDI_SETUP_TIMEOUT_S,
        )
        self._listener = listener
        # How many redirects led to each request, which BiDi counts into the request's row.
        self._hops: Dict[str, int] = {}
        # Selenium runs each event callback on a thread of its own.
        self._lock = threading.Lock()
        self._connection.add_callback(_PAUSED_EVENT, self._on_paused)
        try:
            self._enable(urls)
        except Exception:
            # Closed, it lets every page load through that it may hold by now.
            self.close()
            raise

    def _enable(self, urls: List[str]) -> None:
        self._connection.execute(
            _command(
                "Fetch.enable",
                patterns=[
                    {
                        "urlPattern": _PATTERN_SPECIALS.sub(r"\\\g<0>", url),
                        "resourceType": "Document",
                        "requestStage": "Request",
                    }
                    for url in urls
                ],
            )
        )

    def _on_paused(self, paused: Dict[str, Any]) -> None:
        request = paused["request"]
        row = paused.get("networkId") or paused["requestId"]
        with self._lock:
            hop = self._hops.get(row, 0) + 1 if paused.get("redirectedRequestId") else 0
            self._hops[row] = hop
        self._listener(
            {
                "request": paused["requestId"],
                "method": request["method"],
                "url": request["url"],
                "intercepts": [],
                "rowId": network_row_id(row, hop),
                "navigation": True,
            }
        )

    def provide_response(self, request_id: str, response: Dict[str, Any]) -> None:
        self._connection.execute(
            _command(
                "Fetch.fulfillRequest",
                requestId=request_id,
                responseCode=response["status"],
                responseHeaders=[{"name": name, "value": value} for name, value in header_list(response)],
                body=base64.b64encode(response["body"].encode("utf-8")).decode("ascii"),
                **({"responsePhrase": response["statusText"]} if response.get("statusText") else {}),
            )
        )

    def continue_request(self, request_id: str) -> None:
        self._connection.execute(_command("Fetch.continueRequest", requestId=request_id))

    def fail_request(self, request_id: str) -> None:
        self._connection.execute(_command("Fetch.failRequest", requestId=request_id, errorReason="Failed"))

    def close(self) -> None:
        _close_in_background(self._connection)
