import base64
import threading
import unittest
from unittest import mock
from typing import Any, Dict, List

from selenium_devtools import page_bodies
from selenium_devtools._contract import PAGE_BODY_MAX_BYTES


class FakeConn:
    """Drives selenium's command generator as its WebSocketConnection does, answering from ``replies``."""

    def __init__(self, replies: Dict[str, Any]) -> None:
        self.replies = replies
        self.sent: List[Dict[str, Any]] = []

    def execute(self, command: Any) -> Any:
        payload = next(command)
        self.sent.append(payload)
        reply = self.replies[payload["method"]]
        if isinstance(reply, Exception):
            raise reply
        try:
            command.send(reply)
        except StopIteration as done:
            return done.value
        return None


class FakeNetwork:
    def __init__(self, replies: Dict[str, Any]) -> None:
        self._conn = FakeConn(replies)


class FakeDriver:
    caps: Dict[str, Any] = {}

    def __init__(self, replies: Dict[str, Any]) -> None:
        self.network = FakeNetwork(replies)


class Capturer:
    def __init__(self) -> None:
        self.frames: List[Dict[str, Any]] = []

    def capture_network(self, **kwargs: Any) -> None:
        self.frames.append(kwargs)


def _finalized(**extra: Any) -> Dict[str, Any]:
    return {
        "request_id": "R1",
        "url": "https://site.test/login",
        "method": "GET",
        "timestamp": 2,
        "start_time": 1,
        "wall_time": 1,
        "request_type": "document",
        "status": 200,
        "response_headers": {"content-type": "text/html; charset=utf-8"},
        **extra,
    }


HTML = {"bytes": {"type": "string", "value": "<h1>Login</h1>"}}


class KeepsPageBodyTest(unittest.TestCase):
    def test_reads_a_navigation_answered_with_a_page(self):
        row = {"url": "https://site.test/login", "status": 200, "responseHeaders": {"content-type": "text/html"}}
        self.assertTrue(page_bodies.keeps_page_body("nav-1", row))
        self.assertFalse(page_bodies.keeps_page_body(None, row))
        self.assertFalse(page_bodies.keeps_page_body("", row))
        self.assertFalse(page_bodies.keeps_page_body("nav-1", {**row, "status": 0}))
        self.assertFalse(
            page_bodies.keeps_page_body("nav-1", {**row, "status": 303, "responseHeaders": {"Location": "/secure"}})
        )
        self.assertFalse(page_bodies.keeps_page_body("nav-1", {**row, "responseHeaders": {"content-type": "application/pdf"}}))


class BytesTextTest(unittest.TestCase):
    def test_reads_text_and_base64(self):
        self.assertEqual(page_bodies.bytes_text({"type": "string", "value": "<p>é</p>"}), "<p>é</p>")
        encoded = base64.b64encode("<p>é</p>".encode()).decode()
        self.assertEqual(page_bodies.bytes_text({"type": "base64", "value": encoded}), "<p>é</p>")
        self.assertIsNone(page_bodies.bytes_text(None))


class StartTest(unittest.TestCase):
    def test_registers_one_response_collector_capped_per_body(self):
        driver = FakeDriver({"network.addDataCollector": {"collector": "c1"}})
        stats: Dict[str, Any] = {}
        self.assertTrue(page_bodies.start(driver, stats))
        self.assertEqual(
            driver.network._conn.sent,
            [{
                "method": "network.addDataCollector",
                "params": {"dataTypes": ["response"], "maxEncodedDataSize": PAGE_BODY_MAX_BYTES},
            }],
        )
        self.assertEqual(stats["page_bodies"]["collector"], "c1")

    def test_stays_off_on_a_browser_without_data_collectors(self):
        driver = FakeDriver({"network.addDataCollector": RuntimeError("unknown command")})
        stats: Dict[str, Any] = {}
        with self.assertLogs("selenium_devtools", level="INFO") as logs:
            self.assertFalse(page_bodies.start(driver, stats))
        self.assertNotIn("page_bodies", stats)
        self.assertIn("keeps no response data", logs.output[0])


class SendPageBodyTest(unittest.TestCase):
    def setUp(self):
        self.capturer = Capturer()
        self.order = threading.Lock()

    def _stats(self, replies: Dict[str, Any], kwargs: Dict[str, Any]) -> Dict[str, Any]:
        driver = FakeDriver({"network.addDataCollector": {"collector": "c1"}, **replies})
        stats: Dict[str, Any] = {"recent": {kwargs["request_id"]: kwargs}}
        page_bodies.start(driver, stats)
        self.conn = driver.network._conn
        return stats

    def test_sends_a_page_loads_frame_again_with_its_html(self):
        stats = self._stats({"network.getData": HTML}, _finalized())
        page_bodies.send_page_body(stats, self.capturer, self.order, "nav-1", "R1", "R1")
        self.assertEqual(self.capturer.frames[-1]["response_body"], "<h1>Login</h1>")
        self.assertEqual(self.capturer.frames[-1]["navigation"], "nav-1")
        self.assertEqual(
            self.conn.sent[-1]["params"],
            {"dataType": "response", "collector": "c1", "request": "R1", "disown": True},
        )

    def test_reads_nothing_for_a_subresource_or_a_followed_redirect(self):
        stats = self._stats({"network.getData": HTML}, _finalized())
        page_bodies.send_page_body(stats, self.capturer, self.order, None, "R1", "R1")
        self.assertNotIn("network.getData", [sent["method"] for sent in self.conn.sent])
        redirect = self._stats(
            {"network.getData": HTML},
            _finalized(status=303, response_headers={"location": "/secure"}),
        )
        page_bodies.send_page_body(redirect, self.capturer, self.order, "nav-1", "R1", "R1")
        self.assertEqual(self.capturer.frames, [])
        self.assertNotIn("network.getData", [sent["method"] for sent in self.conn.sent])

    def test_finds_a_redirect_hop_by_its_row_id(self):
        stats = self._stats({"network.getData": HTML}, _finalized(request_id="R1#1"))
        page_bodies.send_page_body(stats, self.capturer, self.order, "nav-1", "R1#1", "R1")
        self.assertEqual(self.capturer.frames[-1]["request_id"], "R1#1")
        self.assertEqual(self.conn.sent[-1]["params"]["request"], "R1")

    def test_leaves_the_row_when_the_browser_has_no_body_and_says_so_once(self):
        stats = self._stats({"network.getData": RuntimeError("no such network data")}, _finalized())
        with self.assertLogs("selenium_devtools", level="INFO") as logs:
            page_bodies.send_page_body(stats, self.capturer, self.order, "nav-1", "R1", "R1")
            page_bodies.send_page_body(stats, self.capturer, self.order, "nav-1", "R1", "R1")
        self.assertEqual(self.capturer.frames, [])
        self.assertEqual(len(logs.output), 1)

    def test_says_once_that_a_body_read_timed_out(self):
        stats = self._stats({"network.getData": HTML}, _finalized())
        with mock.patch.object(page_bodies, "call_within", return_value=None):
            with self.assertLogs("selenium_devtools", level="INFO") as logs:
                page_bodies.send_page_body(stats, self.capturer, self.order, "nav-1", "R1", "R1")
                page_bodies.send_page_body(stats, self.capturer, self.order, "nav-1", "R1", "R1")
        self.assertEqual(self.capturer.frames, [])
        self.assertEqual(len(logs.output), 1)
        self.assertIn("did not answer within 5000 ms", logs.output[0])

    def test_does_nothing_without_a_collector(self):
        page_bodies.send_page_body({"recent": {"R1": _finalized()}}, self.capturer, self.order, "nav-1", "R1", "R1")
        self.assertEqual(self.capturer.frames, [])


if __name__ == "__main__":
    unittest.main()
