import threading
import unittest

from selenium_devtools import bidi, network_twins
from selenium_devtools.capturer import SessionCapturer

from wire_contract import RecordingTransport

T0 = 1_800_000_000_000


def _bidi_kwargs(request_id="bidi-7", wall_time=T0 + 2, **extra):
    return {
        "request_id": request_id,
        "url": "https://site.test/api/user",
        "method": "GET",
        "timestamp": T0 + 3,
        "start_time": wall_time,
        "wall_time": wall_time,
        "request_type": "fetch",
        **extra,
    }


def _page_row(**extra):
    return {
        "id": "page-1",
        "url": "/api/user",
        "method": "GET",
        "type": "fetch",
        "status": 200,
        "timestamp": T0,
        "startTime": 120,
        "endTime": 180,
        "requestBody": "q=1",
        "responseBody": '{"name":"Ada"}',
        **extra,
    }


class FoldPageBodiesTest(unittest.TestCase):
    def setUp(self):
        self.transport = RecordingTransport()
        self.capturer = SessionCapturer(self.transport)
        self.stats = {"order": threading.Lock(), "pending": {}}

    def network_frames(self):
        return [row for scope, data in self.transport.sent if scope == "networkRequests" for row in data]

    def test_folds_bodies_into_a_finalized_bidi_row_under_its_id(self):
        network_twins.remember_finalized(self.stats, _bidi_kwargs(status=200, end_time=T0 + 60))
        folded = network_twins.fold_page_bodies(self.stats, self.capturer, [_page_row()])
        self.assertEqual(folded, 1)
        [row] = self.network_frames()
        self.assertEqual((row["id"], row["status"]), ("bidi-7", 200))
        self.assertEqual((row["requestBody"], row["responseBody"]), ("q=1", '{"name":"Ada"}'))

    def test_folds_into_a_pending_row_so_its_response_frame_keeps_the_bodies(self):
        self.stats["pending"]["bidi-7"] = _bidi_kwargs()
        network_twins.fold_page_bodies(self.stats, self.capturer, [_page_row()])
        response = bidi.response_completed_kwargs(
            {"request": {"request": "bidi-7"}, "response": {"status": 200}, "timestamp": T0 + 60},
            self.stats["pending"],
        )
        self.assertEqual(response["response_body"], '{"name":"Ada"}')

    def test_sends_the_folded_row_while_holding_bidis_lock(self):
        held = []
        self.capturer.capture_network = lambda **kwargs: held.append(self.stats["order"].locked())
        self.stats["pending"]["bidi-7"] = _bidi_kwargs()
        network_twins.fold_page_bodies(self.stats, self.capturer, [_page_row()])
        self.assertEqual(held, [True])

    def test_drops_a_page_row_with_no_twin_and_resource_timing_rows(self):
        network_twins.remember_finalized(self.stats, _bidi_kwargs(url="https://site.test/api/other"))
        folded = network_twins.fold_page_bodies(
            self.stats, self.capturer, [_page_row(), _page_row(id="rt", source="resource-timing")]
        )
        self.assertEqual(folded, 0)
        self.assertEqual(self.network_frames(), [])

    def test_pairs_each_call_to_one_url_with_its_own_row(self):
        network_twins.remember_finalized(self.stats, _bidi_kwargs("b1", T0))
        network_twins.remember_finalized(self.stats, _bidi_kwargs("b2", T0 + 500))
        network_twins.fold_page_bodies(
            self.stats,
            self.capturer,
            [
                _page_row(id="p2", timestamp=T0 + 501, responseBody="second"),
                _page_row(id="p1", timestamp=T0 + 1, responseBody="first"),
            ],
        )
        self.assertEqual(
            [(row["id"], row["responseBody"]) for row in self.network_frames()],
            [("b2", "second"), ("b1", "first")],
        )

    def test_does_nothing_without_bidi_stats(self):
        self.assertEqual(network_twins.fold_page_bodies(None, self.capturer, [_page_row()]), 0)


if __name__ == "__main__":
    unittest.main()
