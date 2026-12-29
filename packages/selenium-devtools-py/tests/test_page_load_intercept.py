import unittest
from unittest import mock

from selenium_devtools import network_replay, page_load_intercept

LOGIN = "https://site.test/login?next=*"
PAGE = {"method": "GET", "url": LOGIN, "occurrence": 0, "status": 200, "headers": {"Content-Type": "text/html"},
        "body": "é", "pageLoad": True}


class Connection:
    """The browser's DevTools socket: what was sent, and the callback its events go to."""

    def __init__(self):
        self.sent = []
        self.on_event = None
        self.refuses = False

    def execute(self, command):
        self.sent.append(next(command))
        if self.refuses:
            raise TimeoutError("timed out")
        return {}

    def add_callback(self, _event, callback):
        self.on_event = callback

    def close(self):
        self.sent.append("closed")


class PageLoadsCase(unittest.TestCase):
    def setUp(self):
        process = mock.patch.object(network_replay, "_process", network_replay._ProcessReplay())
        process.start()
        self.addCleanup(process.stop)
        self.connection = Connection()
        for name, value in (("cdp_endpoint", "ws://x"), ("_open_connection", self.connection)):
            patcher = mock.patch.object(page_load_intercept, name, return_value=value)
            setattr(self, name, patcher.start())
            self.addCleanup(patcher.stop)
        self.stats = {}

    def arm(self, responses=(PAGE,)):
        driver = mock.Mock(caps={"browserName": "chrome"})
        with mock.patch.object(network_replay, "fetch_replay_recording", return_value={"responses": list(responses)}):
            return network_replay.arm(driver, self.stats, test_running=True)

    def paused(self, request_id, **fields):
        self.connection.on_event({"requestId": request_id, "request": {"url": LOGIN, "method": "GET"}, **fields})

    def test_holds_exactly_the_recorded_pages_and_answers_them(self):
        self.assertTrue(self.arm())
        enable = self.connection.sent[0]
        self.assertEqual(enable["method"], "Fetch.enable")
        self.assertEqual(
            enable["params"]["patterns"],
            [{"urlPattern": "https://site.test/login\\?next=\\*", "resourceType": "Document", "requestStage": "Request"}],
        )
        self.paused("a", networkId="n1")
        answer = self.connection.sent[1]
        self.assertEqual(answer["method"], "Fetch.fulfillRequest")
        self.assertEqual((answer["params"]["responseCode"], answer["params"]["body"]), (200, "w6k="))
        self.assertTrue(network_replay.replayed(self.stats, "n1"))
        self.assertEqual(network_replay.take_report()["served"], 1)

    def test_a_page_load_the_recording_does_not_have_goes_to_the_server(self):
        self.arm()
        self.paused("a", networkId="n1")
        self.paused("b", networkId="n1", redirectedRequestId="a")
        self.assertEqual(self.connection.sent[2]["method"], "Fetch.continueRequest")
        self.assertFalse(network_replay.replayed(self.stats, "n1#1"))
        self.assertEqual(network_replay.take_report()["unserved"], [f"GET {LOGIN}"])

    def test_says_so_when_the_browser_cannot_be_reached(self):
        self.cdp_endpoint.return_value = None
        self.assertFalse(self.arm())
        self.assertIn("page loads were not held", network_replay.take_report()["notIntercepted"])

    def test_closes_a_connection_it_could_not_set_up_so_no_page_load_stays_held(self):
        self.connection.refuses = True
        self.assertFalse(self.arm())
        self.assertEqual(self.connection.sent[-1], "closed")
        self.assertIn("timed out", network_replay.take_report()["notIntercepted"])

    def test_sends_each_value_of_a_repeated_header(self):
        self.arm(({**PAGE, "headers": {"Set-Cookie": "a=1\nb=2"}},))
        self.paused("a", networkId="n1")
        self.assertEqual(
            self.connection.sent[1]["params"]["responseHeaders"],
            [{"name": "Set-Cookie", "value": "a=1"}, {"name": "Set-Cookie", "value": "b=2"}],
        )

    def test_a_page_the_recording_could_not_keep_is_let_through_and_reported(self):
        driver = mock.Mock(caps={"browserName": "chrome"})
        recording = {"responses": [], "requests": [{"method": "GET", "url": LOGIN, "pageLoad": True, "unkept": True}]}
        with mock.patch.object(network_replay, "fetch_replay_recording", return_value=recording):
            self.assertTrue(network_replay.arm(driver, self.stats, test_running=True))
        self.paused("a", networkId="n1")
        self.assertEqual(self.connection.sent[-1]["method"], "Fetch.continueRequest")
        self.assertEqual(network_replay.take_report()["unserved"], [f"GET {LOGIN}"])

    def test_lets_go_at_the_runs_end(self):
        self.arm()
        network_replay.stop()
        self.assertEqual(self.connection.sent[-1], "closed")


if __name__ == "__main__":
    unittest.main()
