import io
import json
import unittest
from unittest import mock

from selenium_devtools import network_replay
from selenium_devtools._contract import ENV_REPLAY_FROM, ENV_REUSE_HOST, ENV_REUSE_PORT

URL = "https://site.test/api/user"
PATH_PATTERN = {"type": "pattern", "protocol": "https", "hostname": "site.test", "pathname": "/api/user"}
RESPONSE = {"method": "GET", "url": URL, "occurrence": 0, "status": 200, "statusText": "OK",
            "headers": {"content-type": "application/json"}, "body": "{}"}
ENV = {ENV_REPLAY_FROM: "tests/test_a.py::test_one", ENV_REUSE_HOST: "localhost", ENV_REUSE_PORT: "3000"}


class FetchTest(unittest.TestCase):
    def test_asks_nothing_outside_a_replayed_rerun(self):
        opener = mock.Mock()
        self.assertIsNone(network_replay.fetch_replay_recording({}, opener))
        opener.assert_not_called()

    def test_reads_the_preserved_tests_responses_from_the_backend(self):
        opener = mock.MagicMock()
        opener.return_value.__enter__.return_value = io.BytesIO(json.dumps({"responses": [RESPONSE]}).encode())
        self.assertEqual(network_replay.fetch_replay_recording(ENV, opener), {"responses": [RESPONSE]})
        self.assertEqual(
            opener.call_args.args[0],
            "http://localhost:3000/api/baseline/tests%2Ftest_a.py%3A%3Atest_one/responses",
        )

    def test_lets_the_run_reach_the_server_when_the_backend_cannot_answer(self):
        opener = mock.Mock(side_effect=OSError("refused"))
        self.assertIsNone(network_replay.fetch_replay_recording(ENV, opener))


class ArmAndAnswerTest(unittest.TestCase):
    def setUp(self):
        process = mock.patch.object(network_replay, "_process", network_replay._ProcessReplay())
        process.start()
        self.addCleanup(process.stop)
        self.network = mock.Mock()
        self.network._conn.execute.side_effect = lambda cmd: self.sent.append(next(cmd)) or {"intercept": "i1"}
        self.sent = []
        self.stats = {}

    def arm(
        self, responses=(RESPONSE,), test_running=False, stats=None, network=None, browser="chrome", requests=None
    ):
        driver = mock.Mock(network=network or self.network, caps={"browserName": browser, "browserVersion": "149.0"})
        found = None if responses is None else {"responses": list(responses)}
        if found is not None and requests is not None:
            found["requests"] = requests
        with mock.patch.object(network_replay, "fetch_replay_recording", return_value=found):
            return network_replay.arm(driver, self.stats if stats is None else stats, test_running=test_running)

    @staticmethod
    def held(request="r1", url=URL, intercepts=("i1",), navigation=None):
        return {"isBlocked": True, "intercepts": list(intercepts), "navigation": navigation,
                "request": {"request": request, "method": "GET", "url": url}}

    def test_intercepts_the_recorded_urls(self):
        self.assertTrue(self.arm())
        self.assertEqual(self.sent[0]["method"], "network.addIntercept")
        # Held by its path, so a request whose query changes each run is held too.
        self.assertEqual(self.sent[0]["params"]["urlPatterns"], [PATH_PATTERN])

    def test_answers_from_the_recording_once_a_test_runs_and_fails_a_call_it_does_not_have(self):
        self.arm(test_running=True)
        before = len(network_replay.blocked_requests())
        network_replay.handle_request_sent(self.stats, self.held("r1"))
        network_replay.handle_request_sent(self.stats, self.held("r2"))
        provided, failed = self.sent[1], self.sent[2]
        self.assertEqual(provided["method"], "network.provideResponse")
        self.assertEqual(provided["params"]["reasonPhrase"], "OK")
        self.assertEqual(provided["params"]["body"], {"type": "string", "value": "{}"})
        self.assertEqual(failed, {"method": "network.failRequest", "params": {"request": "r2"}})
        self.assertEqual(network_replay.blocked_requests()[before:], [f"GET {URL}"])

    def test_counts_nothing_before_the_test_starts(self):
        self.arm()
        network_replay.handle_request_sent(self.stats, self.held("setup"))
        network_replay.start_test()
        network_replay.handle_request_sent(self.stats, self.held("r1"))
        self.assertEqual([c["method"] for c in self.sent[1:]], ["network.continueRequest", "network.provideResponse"])

    def test_reports_the_calls_it_served_and_those_the_recording_had_no_response_for(self):
        # The recording made a second call it kept no body for: it reaches the server. A third is blocked, and listed as such.
        self.arm(test_running=True, requests=[{"method": "GET", "url": URL, "call": True}] * 2)
        network_replay.handle_request_sent(self.stats, self.held("r1"))
        network_replay.handle_request_sent(self.stats, self.held("r2"))
        network_replay.handle_request_sent(self.stats, self.held("r3"))
        self.assertEqual(
            network_replay.take_report(), {"served": 1, "unserved": [f"GET {URL}"], "blocked": [f"GET {URL}"]}
        )
        self.assertEqual(network_replay.take_report(), {"served": 0, "unserved": []})

    def test_sends_a_recorded_redirect_to_the_server_over_bidi(self):
        redirect = {**RESPONSE, "status": 303, "headers": {"Location": "/login"}, "body": "", "pageLoad": True}
        self.arm(responses=(redirect,), test_running=True, browser="firefox")
        network_replay.handle_request_sent(self.stats, self.held("r1", navigation="n1"))
        self.assertEqual(self.sent[-1], {"method": "network.continueRequest", "params": {"request": "r1"}})
        self.assertEqual(
            network_replay.take_report(),
            {"served": 0, "unserved": [f"GET {URL} (this browser follows no recorded redirect)"]},
        )

    def test_answers_a_call_with_the_redirect_it_was_recorded_with(self):
        self.arm(responses=({**RESPONSE, "status": 303, "headers": {"Location": "/login"}, "body": ""},), test_running=True)
        network_replay.handle_request_sent(self.stats, self.held("r1"))
        self.assertEqual(self.sent[-1]["method"], "network.provideResponse")
        self.assertEqual(network_replay.take_report(), {"served": 1, "unserved": []})

    def test_reports_a_recorded_response_the_browser_refused_as_reaching_the_server(self):
        self.arm(test_running=True)

        def refuse_provide(cmd):
            command = next(cmd)
            self.sent.append(command)
            if command["method"] == "network.provideResponse":
                raise RuntimeError("invalid argument")
            return {}

        self.network._conn.execute.side_effect = refuse_provide
        network_replay.handle_request_sent(self.stats, self.held("r1"))
        self.assertEqual(
            network_replay.take_report(),
            {"served": 0, "unserved": [f"GET {URL} (the browser refused its recorded response)"]},
        )

    def test_reports_a_session_that_could_not_intercept(self):
        self.arm(test_running=True)
        network_replay.not_intercepting("the browser session offers no WebDriver BiDi")
        self.assertEqual(
            network_replay.take_report()["notIntercepted"], "the browser session offers no WebDriver BiDi"
        )

    def test_lets_a_request_through_when_the_browser_refuses_its_recorded_response(self):
        self.arm(test_running=True)

        def refuse_provide(cmd):
            command = next(cmd)
            self.sent.append(command)
            if command["method"] == "network.provideResponse":
                raise RuntimeError("invalid argument")
            return {}

        self.network._conn.execute.side_effect = refuse_provide
        network_replay.handle_request_sent(self.stats, self.held("r1"))
        self.assertEqual(
            [c["method"] for c in self.sent[1:]], ["network.provideResponse", "network.continueRequest"]
        )

    def test_notes_each_hop_it_answers_before_sending_the_answer_and_none_it_lets_through(self):
        self.arm(test_running=True)
        noted_when_sent = []

        def provide(cmd):
            command = next(cmd)
            self.sent.append(command)
            if command["method"] == "network.provideResponse":
                noted_when_sent.append(network_replay.replayed(self.stats, "r1"))
            return {}

        self.network._conn.execute.side_effect = provide
        network_replay.handle_request_sent(self.stats, self.held("r1"))
        network_replay.handle_request_sent(self.stats, self.held("r2"))
        self.assertEqual(noted_when_sent, [True])
        self.assertTrue(network_replay.replayed(self.stats, "r1"))
        self.assertFalse(network_replay.replayed(self.stats, "r2"))

    def test_notes_a_redirect_hop_by_its_row(self):
        self.arm(test_running=True)
        network_replay.handle_request_sent(self.stats, {**self.held("r1"), "redirectCount": 1})
        self.assertTrue(network_replay.replayed(self.stats, "r1#1"))
        self.assertFalse(network_replay.replayed(self.stats, "r1"))

    def test_forgets_a_hop_whose_recorded_response_the_browser_refused(self):
        self.arm(test_running=True)

        def refuse_provide(cmd):
            command = next(cmd)
            if command["method"] == "network.provideResponse":
                raise RuntimeError("invalid argument")
            return {}

        self.network._conn.execute.side_effect = refuse_provide
        network_replay.handle_request_sent(self.stats, self.held("r1"))
        self.assertFalse(network_replay.replayed(self.stats, "r1"))

    def test_nothing_is_replayed_outside_a_replayed_rerun(self):
        self.assertFalse(network_replay.replayed({}, "r1"))
        self.assertFalse(network_replay.replayed(None, "r1"))

    def test_answers_a_request_held_before_the_intercept_id_came_back(self):
        def add_intercept_while_a_request_is_held(cmd):
            command = next(cmd)
            self.sent.append(command)
            if command["method"] == "network.addIntercept":
                network_replay.handle_request_sent(self.stats, self.held("early"))
                return {"intercept": "i1"}
            return {}

        self.network._conn.execute.side_effect = add_intercept_while_a_request_is_held
        self.assertTrue(self.arm(test_running=True))
        self.assertEqual(self.sent[1]["method"], "network.provideResponse")
        self.assertEqual(self.sent[1]["params"]["request"], "early")

    def test_a_test_started_before_its_driver_counts_from_arming(self):
        network_replay.start_test()
        self.arm(test_running=False)
        network_replay.handle_request_sent(self.stats, self.held("r1"))
        self.assertEqual(self.sent[1]["method"], "network.provideResponse")

    def test_a_driver_armed_during_collection_counts_nothing_until_a_test_starts(self):
        self.arm(test_running=False)
        network_replay.handle_request_sent(self.stats, self.held("collect"))
        self.assertEqual(self.sent[1], {"method": "network.continueRequest", "params": {"request": "collect"}})

    def test_numbers_a_buffered_request_before_releasing_the_lock(self):
        """Selenium calls back on other threads; numbering outside the lock let a later request take occurrence 0."""
        locked_while_numbering = []
        real_match = network_replay.ReplayResponder.match

        def match(responder, method, url, navigation):
            locked_while_numbering.append(self.stats["replay"]["lock"].locked())
            return real_match(responder, method, url, navigation)

        def add_intercept_while_a_request_is_held(cmd):
            command = next(cmd)
            self.sent.append(command)
            if command["method"] == "network.addIntercept":
                network_replay.handle_request_sent(self.stats, self.held("early"))
                return {"intercept": "i1"}
            return {}

        self.network._conn.execute.side_effect = add_intercept_while_a_request_is_held
        with mock.patch.object(network_replay.ReplayResponder, "match", match):
            self.arm(test_running=True)
            network_replay.handle_request_sent(self.stats, self.held("later"))
        self.assertEqual(locked_while_numbering, [True, True])

    def test_leaves_a_request_another_intercept_holds(self):
        self.arm(test_running=True)
        network_replay.handle_request_sent(self.stats, self.held(intercepts=["someone-elses"]))
        self.assertEqual(len(self.sent), 1)

    def test_holds_a_page_load_over_the_browsers_own_address_under_chromedriver_and_over_bidi_elsewhere(self):
        page = {**RESPONSE, "url": "https://site.test/login", "body": "<h1>Login</h1>", "pageLoad": True}
        with mock.patch("selenium_devtools.page_load_intercept.PageLoadIntercept") as pages:
            self.assertTrue(self.arm(responses=(page, RESPONSE), test_running=True))
        self.assertEqual(pages.call_args.args[1], ["https://site.test/login"])
        self.assertEqual(self.sent[0]["params"]["urlPatterns"], [PATH_PATTERN])
        pages.call_args.args[2](
            {"request": "p1", "method": "GET", "url": "https://site.test/login", "intercepts": [], "rowId": "n1",
             "navigation": True}
        )
        self.assertEqual(pages.return_value.provide_response.call_args.args[0], "p1")
        self.sent.clear()
        self.assertTrue(self.arm(responses=(page, RESPONSE), browser="firefox"))
        self.assertEqual(
            self.sent[0]["params"]["urlPatterns"],
            [{"type": "string", "pattern": "https://site.test/login"}, PATH_PATTERN],
        )

    def test_arms_nothing_with_no_responses(self):
        self.assertFalse(self.arm(responses=()))
        self.assertNotIn("replay", self.stats)

    def test_arms_nothing_outside_a_rerun(self):
        self.assertFalse(self.arm(responses=None))
        self.assertNotIn("replay", self.stats)

    def test_counts_every_driver_on_one_responder(self):
        second = {"RESPONSE_1": dict(RESPONSE, occurrence=1, body="second")}
        self.arm(responses=(RESPONSE, second["RESPONSE_1"]), test_running=True)
        network_replay.handle_request_sent(self.stats, self.held("r1"))
        other_stats, other_network = {}, mock.Mock()
        other_sent = []
        other_network._conn.execute.side_effect = lambda cmd: other_sent.append(next(cmd)) or {"intercept": "i2"}
        self.arm(stats=other_stats, network=other_network)
        network_replay.handle_request_sent(other_stats, self.held("r2", intercepts=["i2"]))
        self.assertEqual(self.sent[1]["params"]["body"]["value"], "{}")
        self.assertEqual(other_sent[1]["params"]["body"]["value"], "second")

    def test_removes_an_intercept_that_lands_after_the_ceiling_and_releases_what_it_holds(self):
        def late(driver, call, seconds, fallback, what, undo=None):
            network_replay.handle_request_sent(self.stats, self.held("held", intercepts=["late"]))
            undo({"intercept": "late"})
            return fallback

        with mock.patch.object(network_replay, "call_with_timeout", side_effect=late):
            self.assertFalse(self.arm(test_running=True))
        network_replay.handle_request_sent(self.stats, self.held("after", intercepts=["late"]))
        self.assertEqual(
            [(c["method"], c["params"]) for c in self.sent],
            [
                ("network.continueRequest", {"request": "held"}),
                ("network.removeIntercept", {"intercept": "late"}),
                ("network.continueRequest", {"request": "after"}),
            ],
        )


if __name__ == "__main__":
    unittest.main()


class BlockUnrecordedTest(unittest.TestCase):
    """A replay keeps every request the recording does not have from the server."""

    def setUp(self):
        process = mock.patch.object(network_replay, "_process", network_replay._ProcessReplay())
        process.start()
        self.addCleanup(process.stop)
        self.network = mock.Mock()
        self.sent = []
        self.network._conn.execute.side_effect = lambda cmd: self.sent.append(next(cmd)) or {"intercept": "i1"}

    def test_a_request_whose_query_changes_each_run_takes_the_recorded_call_to_its_path(self):
        poll = {**RESPONSE, "url": f"{URL}?sid=old&t=1", "body": "poll"}
        driver = mock.Mock(network=self.network, caps={"browserName": "chrome", "browserVersion": "149.0"})
        stats = {}
        with mock.patch.object(network_replay, "fetch_replay_recording", return_value={"responses": [poll]}):
            network_replay.arm(driver, stats, test_running=True)
        network_replay.handle_request_sent(stats, ArmAndAnswerTest.held("r1", url=f"{URL}?sid=new&t=2"))
        self.assertEqual(self.sent[1]["method"], "network.provideResponse")
        self.assertEqual(self.sent[1]["params"]["body"], {"type": "string", "value": "poll"})

    def test_the_page_is_told_the_recorded_paths_and_the_run_notes_what_was_blocked(self):
        recording = {
            "responses": [RESPONSE],
            "requests": [{"method": "POST", "url": "https://site.test/login", "beforeTest": True}, {"method": "GET", "url": f"{URL}?t=1"}],
        }
        driver = mock.Mock()
        driver.script.pin.return_value = "guard-1"
        with mock.patch.object(network_replay, "fetch_replay_recording", return_value=recording):
            self.assertIsNone(network_replay.prepare_pages(driver, mock.Mock()))
        driver.script.pin.assert_called_once_with(
            network_replay.replay_guard_preload({"paths": ["POST https://site.test/login", f"GET {URL}"]})
        )
        network_replay.note_blocked(["GET https://site.test/extra", 42])
        self.assertEqual(network_replay.blocked_requests(), ["GET https://site.test/extra"])
        with self.assertLogs("selenium_devtools", level="INFO") as logs:
            network_replay.stop()
        driver.script.unpin.assert_called_once_with("guard-1")
        self.assertIn(
            "replay: blocked 1 request(s) the recording does not have: GET https://site.test/extra",
            "\n".join(logs.output),
        )
