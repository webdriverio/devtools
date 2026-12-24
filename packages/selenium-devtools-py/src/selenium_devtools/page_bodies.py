"""Reads each page load's HTML over a BiDi data collector, since BiDi's network events never carry a body; mirrors core/src/page-bodies.ts."""

from __future__ import annotations

import base64
import logging
import re
from typing import Any, Dict, Optional

from ._contract import PAGE_BODY_MAX_BYTES, PAGE_BODY_TIMEOUT_S
from .capture_calls import BIDI_SETUP_TIMEOUT_S, call_within, call_with_timeout
from .constants import LOGGER_NAME
from .frames import network_request
from .network_twins import finalized_frame, redirect_target

_log = logging.getLogger(f"{LOGGER_NAME}.bidi")


_HTML_TYPE = re.compile(r"^\s*(?:text/html|application/xhtml\+xml)\s*(?:;|$)", re.IGNORECASE)
_CHARSET = re.compile(r';\s*charset\s*=\s*"?([^";\s]+)', re.IGNORECASE)


def _is_utf8_html(headers: Any) -> bool:
    # Read as UTF-8 text, so a PDF, an image or a page in another charset would be stored garbled.
    content_type = next(
        (value for name, value in (headers or {}).items() if name.lower() == "content-type"), None
    )
    if content_type is None or not _HTML_TYPE.search(content_type):
        return False
    charset = _CHARSET.search(content_type)
    return charset is None or re.fullmatch(r"utf-?8", charset.group(1), re.IGNORECASE) is not None


def keeps_page_body(navigation: Any, row: Dict[str, Any]) -> bool:
    """Whether a response's HTML is read: a page load or form submit (its event names a navigation) answered with a UTF-8 page, not a followed redirect."""
    is_navigation = len(navigation) > 0 if isinstance(navigation, str) else navigation is not None
    status = row.get("status")
    return (
        is_navigation
        and isinstance(status, int)
        and not isinstance(status, bool)
        and status > 0
        and redirect_target(row) is None
        and _is_utf8_html(row.get("responseHeaders"))
    )


def navigation_id_of(navigation: Any) -> str:
    """The navigation id a page load's row is marked with: BiDi's string, or '' where none was passed on."""
    if isinstance(navigation, str):
        return navigation
    navigation_id = getattr(navigation, "navigationId", None)
    return navigation_id if isinstance(navigation_id, str) else ""


def bytes_text(value: Any) -> Optional[str]:
    """A kept body as text; a browser may send it base64-encoded."""
    if not isinstance(value, dict) or not isinstance(value.get("value"), str):
        return None
    if value.get("type") == "base64":
        return base64.b64decode(value["value"]).decode("utf-8", "replace")
    return value["value"]


def execute(network: Any, method: str, params: Dict[str, Any]) -> Any:
    """Send one BiDi command over the driver's connection and wait for its result."""
    # selenium has no public way to send one BiDi command; its generated modules send through the same pair.
    from selenium.webdriver.common.bidi.common import command_builder

    return network._conn.execute(command_builder(method, params))


def start(driver: Any, stats: Dict[str, Any]) -> bool:
    """Registers the collector the browser keeps response data in; False when it has none to offer."""
    network = driver.network
    params = {"dataTypes": ["response"], "maxEncodedDataSize": PAGE_BODY_MAX_BYTES}
    try:
        result = call_with_timeout(
            driver,
            lambda _cancelled: execute(network, "network.addDataCollector", params),
            BIDI_SETUP_TIMEOUT_S,
            None,
            "network.addDataCollector",
        )
    except Exception as exc:  # noqa: BLE001, a browser without data collectors lists pages without their HTML
        _log.info("page bodies: the browser keeps no response data (%s); page loads are listed without their HTML", exc)
        return False
    collector = (result or {}).get("collector")
    if not collector:
        return False
    stats["page_bodies"] = {"network": network, "collector": collector, "warned": False}
    return True


def _body_of(recorder: Dict[str, Any], request_id: str) -> Optional[str]:
    params = {"dataType": "response", "collector": recorder["collector"], "request": request_id, "disown": True}
    try:
        result = call_within(PAGE_BODY_TIMEOUT_S, lambda: execute(recorder["network"], "network.getData", params))
    except Exception as exc:  # noqa: BLE001, the row stays as it was
        _warn_once(recorder, str(exc))
        return None
    if result is None:
        # call_within gives None only when the browser has not answered in time; a reply is a dict.
        _warn_once(recorder, f"the browser did not answer within {int(PAGE_BODY_TIMEOUT_S * 1000)} ms")
        return None
    return bytes_text(result.get("bytes"))


def _warn_once(recorder: Dict[str, Any], reason: str) -> None:
    # Once: a page with no body to give (a 204, a body over the cap) fails the same way every time.
    if not recorder["warned"]:
        recorder["warned"] = True
        _log.info("page bodies: a page load's HTML could not be read (%s)", reason)


def send_page_body(
    stats: Dict[str, Any],
    capturer: Any,
    order: Any,
    navigation: Any,
    row_id: str,
    request_id: str,
) -> None:
    """After a response's frame is sent: a page load's row is sent again with its HTML, under BiDi's lock as its handlers send."""
    recorder = stats.get("page_bodies")
    if not recorder:
        return
    with order:
        kwargs = finalized_frame(stats, row_id)
        row = network_request(**kwargs) if kwargs else None
    if row is None or not keeps_page_body(navigation, row):
        return
    body = _body_of(recorder, request_id)
    if body is None:
        return
    with order:
        latest = finalized_frame(stats, row_id)
        if latest is None:
            return
        latest["response_body"] = body
        latest["navigation"] = navigation_id_of(navigation)
        capturer.capture_network(**latest)
