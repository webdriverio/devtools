import io
import json
import unittest
from unittest import mock

from selenium_devtools import network_replay, ordered_replay
from selenium_devtools._contract import ENV_REPLAY_FROM, ENV_REUSE_HOST, ENV_REUSE_PORT, ORDER_REPLAY_EXPRESSION

URL = "http://127.0.0.1:4570/user"
EVENT = {"doc": 1000, "seq": 1, "t": 10, "kind": "answer", "method": "GET", "url": URL, "call": 0}
ORDER = {"events": [EVENT], "commands": [{"command": "clickElement", "pageSeq": {"doc": 1000, "seq": 1}}]}
RESPONSE = {"method": "GET", "url": URL, "occurrence": 0, "status": 200, "headers": {}, "body": "{}"}
ENV = {ENV_REPLAY_FROM: "test_a.py::test_one", ENV_REUSE_HOST: "localhost", ENV_REUSE_PORT: "3000"}


class Page:
    def __init__(self):
        self.preloads = []
        self.removed = []

    def step(self, step):
        return {"seen": step["step"] != "expect", "settled": True, "doc": step["event"]["doc"]}

    def add_preload_script(self, declaration):
        self.preloads.append(declaration)
        return f"p{len(self.preloads)}"

    def remove_preload_script(self, script_id):
        self.removed.append(script_id)


class SchedulerTest(unittest.TestCase):
    def held(self, log, url=URL):
        return ordered_replay.HeldRequest("GET", url, lambda: log.append("answer"), lambda: log.append("fail"))

    def test_a_held_request_waits_for_its_turn(self):
        log = []
        ordered = ordered_replay.OrderedReplay(ORDER)
        ordered.arm_page(Page())
        ordered.hold(self.held(log))
        self.assertEqual(log, [])
        ordered.before_command("clickElement")
        self.assertEqual(log, ["answer"])
        self.assertEqual(ordered.released, 1)

    def test_a_test_script_has_its_requests_answered_at_once(self):
        log = []
        ordered = ordered_replay.OrderedReplay(ORDER)
        ordered.pass_through(True)
        ordered.hold(self.held(log))
        self.assertEqual(log, ["answer"])

    def test_a_request_the_page_never_makes_is_skipped(self):
        ordered = ordered_replay.OrderedReplay(ORDER)
        ordered.arm_page(Page())
        with mock.patch.object(ordered_replay, "REQUEST_WITHIN_S", 0.01):
            ordered.before_command("clickElement")
        self.assertEqual(ordered.skipped, [f"answer GET {URL}"])

    def test_reports_what_each_test_released_and_skipped(self):
        ordered = ordered_replay.OrderedReplay(ORDER)
        ordered.arm_page(Page())
        ordered.hold(self.held([]))
        ordered.before_command("clickElement")
        self.assertEqual(ordered.take_report(), {"released": 1, "skipped": [], "unreached": [], "checked": False})
        self.assertEqual(ordered.take_report(), {"released": 0, "skipped": [], "unreached": [], "checked": False})
        unmatched = ordered_replay.OrderedReplay(ORDER)
        unmatched.arm_page(Page())
        self.assertEqual(unmatched.take_report()["unreached"], [])

    def test_reports_only_the_ending_tests_unreached_commands(self):
        suite = {
            "events": [],
            "commands": [
                {"command": "get", "pageSeq": {"doc": 1, "seq": 0}, "test": "a"},
                {"command": "getElementText", "pageSeq": {"doc": 1, "seq": 0}, "test": "a"},
                {"command": "get", "pageSeq": {"doc": 1, "seq": 0}, "test": "b"},
                {"command": "getTitle", "pageSeq": {"doc": 1, "seq": 0}, "test": "b"},
            ],
        }
        ordered = ordered_replay.OrderedReplay(suite)
        ordered.arm_page(Page())
        ordered.before_command("get")
        self.assertEqual(ordered.take_report()["unreached"], ["getElementText"])
        ordered.before_command("get")
        ordered.before_command("getTitle")
        self.assertEqual(ordered.take_report()["unreached"], [])
        skipping = ordered_replay.OrderedReplay(ORDER)
        skipping.arm_page(Page())
        with mock.patch.object(ordered_replay, "REQUEST_WITHIN_S", 0.01):
            skipping.before_command("clickElement")
        self.assertEqual(skipping.take_report()["skipped"], [f"answer GET {URL}"])

    def test_the_test_end_answers_what_is_still_held(self):
        log = []
        ordered = ordered_replay.OrderedReplay(ORDER)
        ordered.hold(self.held(log))
        ordered.release_held()
        self.assertEqual(log, ["answer"])

    def test_stop_removes_its_preloads(self):
        page = Page()
        ordered = ordered_replay.OrderedReplay(ORDER)
        ordered.arm_page(page)
        ordered.stop()
        self.assertEqual(page.preloads, [ordered_replay.order_replay_preload()])
        self.assertEqual(page.removed, ["p1"])

    def test_a_page_that_cannot_take_the_preload_is_not_armed(self):
        page = mock.Mock()
        page.add_preload_script.side_effect = RuntimeError("no BiDi")
        ordered = ordered_replay.OrderedReplay(ORDER)
        self.assertFalse(ordered.arm_page(page))
        self.assertFalse(ordered.armed)

    def test_a_session_that_refuses_the_preload_does_not_replace_an_armed_one(self):
        log = []
        armed, refusing = Page(), mock.Mock()
        refusing.add_preload_script.side_effect = RuntimeError("no BiDi")
        ordered = ordered_replay.OrderedReplay(ORDER)
        ordered.arm_page(armed)
        ordered.arm_page(refusing)
        ordered.hold(self.held(log))
        ordered.before_command("clickElement")
        self.assertEqual(log, ["answer"])
        refusing.step.assert_not_called()

    def test_follows_one_browser_at_a_time(self):
        first, second = object(), object()
        ordered = ordered_replay.OrderedReplay(ORDER)
        self.assertTrue(ordered.arm_page(Page(), first))
        self.assertFalse(ordered.arm_page(Page(), second))
        self.assertTrue(ordered.follows(first))
        self.assertFalse(ordered.follows(second))
        ordered.forget(first)
        self.assertTrue(ordered.arm_page(Page(), second))
        self.assertTrue(ordered.follows(second))

    def test_a_blocking_command_gets_its_windows_held_answers_up_to_the_input(self):
        log = []
        order = {
            "events": [EVENT, {**EVENT, "seq": 2, "kind": "input", "input": "click"}],
            "commands": [{"command": "w3cExecuteScriptAsync", "pageSeq": {"doc": 1000, "seq": 0}},
                         {"command": "clickElement", "pageSeq": {"doc": 1000, "seq": 2}}],
        }
        ordered = ordered_replay.OrderedReplay(order)
        ordered.arm_page(Page())
        ordered.hold(self.held(log))
        ordered.before_command("w3cExecuteScriptAsync")
        self.assertEqual(log, [])
        ordered.release_ready_in_window()
        self.assertEqual(log, ["answer"])
        self.assertEqual(ordered.released, 1)

    def test_a_waiting_command_releases_only_through_where_it_returned(self):
        # The recorded find returned after /user answered (seq 1) and before a timer removed the button (seq 2): the
        # replay must not fire that timer ahead of the find, or the find fails where the recorded one succeeded.
        log = []
        page = Page()
        steps = []
        page.step = lambda step: steps.append(f"{step['step']} {step['event']['seq']}") or {
            "seen": step["step"] != "expect", "settled": True, "doc": step["event"]["doc"]}
        order = {
            "events": [EVENT, {**EVENT, "seq": 2, "kind": "timer", "made": 0}],
            "commands": [{"command": "findElement", "pageSeq": {"doc": 1000, "seq": 0}, "until": {"doc": 1000, "seq": 1}},
                         {"command": "clickElement", "pageSeq": {"doc": 1000, "seq": 2}}],
        }
        ordered = ordered_replay.OrderedReplay(order)
        ordered.arm_page(page)
        ordered.hold(self.held(log))
        ordered.before_command("findElement")
        ordered.release_ready_in_window()
        self.assertEqual(log, ["answer"])
        self.assertNotIn("fire 2", steps)
        ordered.before_command("clickElement")
        self.assertIn("fire 2", steps)

    def test_on_placed_runs_at_the_commands_place_before_what_precedes_its_input(self):
        log = []
        order = {
            "events": [EVENT, {**EVENT, "seq": 2, "kind": "input", "input": "click"}],
            "commands": [{"command": "clickElement", "pageSeq": {"doc": 1000, "seq": 0}},
                         {"command": "findElement", "pageSeq": {"doc": 1000, "seq": 2}}],
        }
        ordered = ordered_replay.OrderedReplay(order)
        ordered.arm_page(Page())
        ordered.hold(self.held(log))
        ordered.before_command("clickElement", lambda: log.append("placed"))
        self.assertEqual(log, ["placed", "answer"])

    def test_a_flushed_request_keeps_its_call_position(self):
        log = []
        second = {**EVENT, "seq": 2, "call": 1}
        order = {"events": [EVENT, second],
                 "commands": [{"command": "clickElement", "pageSeq": {"doc": 1000, "seq": 2}}]}
        ordered = ordered_replay.OrderedReplay(order)
        ordered.arm_page(Page())
        ordered.hold(self.held(log))
        ordered.release_held()
        self.assertEqual(log, ["answer"])
        # The page's second call to the URL is held after the first was flushed: it is answered as call 1, not call 0.
        later = []
        ordered.hold(ordered_replay.HeldRequest("GET", URL, lambda: later.append("call 1"), lambda: None))
        ordered.before_command("clickElement")
        self.assertEqual(later, ["call 1"])

    def test_a_request_flushed_after_its_event_was_skipped_leaves_the_next_document_alone(self):
        later = {**EVENT, "doc": 2000}
        order = {"events": [EVENT, later],
                 "commands": [{"command": "clickElement", "pageSeq": {"doc": 1000, "seq": 1}},
                              {"command": "findElement", "pageSeq": {"doc": 2000, "seq": 1}}]}
        ordered = ordered_replay.OrderedReplay(order)
        ordered.arm_page(Page())
        with mock.patch.object(ordered_replay, "REQUEST_WITHIN_S", 0.01):
            ordered.before_command("clickElement")
        self.assertEqual(len(ordered.skipped), 1)
        log = []
        ordered.hold(self.held(log))
        ordered.release_held()
        self.assertEqual(log, ["answer"])
        new = []
        ordered.hold(ordered_replay.HeldRequest("GET", URL, lambda: new.append("doc 2000 call 0"), lambda: None))
        ordered.before_command("findElement")
        self.assertEqual(new, ["doc 2000 call 0"])

    def test_a_flushed_request_keeps_its_own_call_when_the_recording_answered_out_of_call_order(self):
        # The recording answered call 1 (seq 1) before call 0 (seq 2); only call 0 is held at the test's end.
        order = {"events": [{**EVENT, "call": 1}, {**EVENT, "seq": 2, "call": 0}],
                 "commands": [{"command": "clickElement", "pageSeq": {"doc": 1000, "seq": 2}}]}
        log = []
        page = Page()
        page.step = lambda step: (log.append(f"{step['step']} {step['event']['seq']}") if step["step"] == "settle" else None) or {
            "seen": step["step"] != "expect", "settled": True, "doc": step["event"]["doc"]}
        ordered = ordered_replay.OrderedReplay(order)
        ordered.arm_page(page)
        ordered.hold(ordered_replay.HeldRequest("GET", URL, lambda: log.append("answer call 0"), lambda: None))
        ordered.release_held()
        ordered.hold(ordered_replay.HeldRequest("GET", URL, lambda: log.append("answer call 1"), lambda: None))
        ordered.before_command("clickElement")
        # Call 1 is answered on its own turn, seq 1; call 0's turn finds it answered at the flush.
        self.assertEqual(log, ["answer call 0", "answer call 1", "settle 1", "settle 2"])

    def test_after_stop_a_request_is_answered_at_once(self):
        log = []
        ordered = ordered_replay.OrderedReplay(ORDER)
        ordered.stop()
        ordered.hold(self.held(log))
        self.assertEqual(log, ["answer"])

    def test_claims_only_what_the_recording_answered(self):
        ordered = ordered_replay.OrderedReplay(ORDER)
        self.assertTrue(ordered.claims("get", URL + "#x"))
        self.assertFalse(ordered.claims("GET", "http://127.0.0.1:4570/settings"))
        self.assertEqual(ordered.urls(), [URL])


class FetchTest(unittest.TestCase):
    def fetch(self, body):
        opener = mock.MagicMock()
        opener.return_value.__enter__.return_value = io.BytesIO(json.dumps(body).encode())
        return network_replay.fetch_replay_recording(ENV, opener)

    def test_keeps_an_order_a_replay_can_follow(self):
        self.assertEqual(self.fetch({"responses": [RESPONSE], "order": ORDER}), {"responses": [RESPONSE], "order": ORDER})

    def test_drops_an_order_with_no_placed_command(self):
        order = {"events": [EVENT], "commands": [{"command": "get"}]}
        self.assertEqual(self.fetch({"responses": [RESPONSE], "order": order}), {"responses": [RESPONSE]})


class HoldAtTheInterceptTest(unittest.TestCase):
    def setUp(self):
        process = mock.patch.object(network_replay, "_process", network_replay._ProcessReplay())
        process.start()
        self.addCleanup(process.stop)
        self.sent = []
        self.network = mock.Mock()
        self.network._conn.execute.side_effect = lambda cmd: self.sent.append(next(cmd)) or {"intercept": "i1"}
        self.driver = mock.Mock(network=self.network, caps={"browserName": "chrome"})
        self.run_script = mock.Mock(side_effect=lambda script, step: {"seen": step["step"] != "expect", "settled": True, "doc": 1000})
        self.stats = {}
        with mock.patch.object(network_replay, "fetch_replay_recording", return_value={"responses": [RESPONSE], "order": ORDER}):
            self.ordered = network_replay.prepare_pages(self.driver, self.run_script)
            network_replay.arm(self.driver, self.stats, test_running=True, ordered=self.ordered)

    @staticmethod
    def blocked(url=URL, navigation=None):
        return {"isBlocked": True, "intercepts": ["i1"], "navigation": navigation,
                "request": {"request": "r1", "method": "GET", "url": url}}

    def methods(self):
        return [sent["method"] for sent in self.sent]

    def test_the_replay_preload_goes_in_before_the_intercept(self):
        self.assertIsNotNone(self.ordered)
        # The page's guard goes in first, then the ordered replay's own preload.
        pinned = [call.args[0] for call in self.driver.script.pin.call_args_list]
        self.assertEqual(len(pinned), 2)
        self.assertIn("__wdioReplayGuard", pinned[0])
        self.assertEqual(pinned[1], ordered_replay.order_replay_preload())
        self.assertEqual(self.methods(), ["network.addIntercept"])

    def test_a_request_the_recording_ordered_is_answered_on_its_turn(self):
        network_replay.handle_request_sent(self.stats, self.blocked())
        self.assertEqual(self.methods(), ["network.addIntercept"])
        self.ordered.before_command("clickElement")
        self.assertEqual(self.methods(), ["network.addIntercept", "network.provideResponse"])
        self.assertEqual(self.run_script.call_args_list[-1].args[0], ORDER_REPLAY_EXPRESSION)

    def test_a_session_that_did_not_take_the_preload_answers_at_once(self):
        stats = {}
        network_replay.arm(self.driver, stats, test_running=True, ordered=None)
        network_replay.handle_request_sent(stats, self.blocked())
        self.assertEqual(self.methods()[-1], "network.provideResponse")

    def test_a_page_load_never_waits_for_a_turn(self):
        network_replay.handle_request_sent(self.stats, self.blocked(navigation="n1"))
        self.assertEqual(self.methods(), ["network.addIntercept", "network.continueRequest"])

    def test_a_request_the_recording_saw_fail_fails(self):
        self.ordered._events[0] = {**EVENT, "kind": "answer-failed"}
        network_replay.handle_request_sent(self.stats, self.blocked())
        self.ordered.before_command("clickElement")
        self.assertEqual(self.sent[-1], {"method": "network.failRequest", "params": {"request": "r1"}})

    def test_a_preload_the_driver_never_answers_is_given_up_on(self):
        driver = mock.Mock(caps={"browserName": "chrome", "browserVersion": "156.0"})
        page = network_replay._DriverOrderPage(driver, self.run_script)
        with mock.patch.object(network_replay, "call_with_timeout", return_value=None):
            with self.assertRaises(RuntimeError):
                page.add_preload_script("() => {}")

    def test_a_request_is_queued_in_the_section_that_picked_its_response(self):
        locked = []
        enqueue = self.ordered.enqueue
        self.ordered.enqueue = lambda held: locked.append(self.stats["replay"]["lock"].locked()) or enqueue(held)
        network_replay.handle_request_sent(self.stats, self.blocked())
        self.assertEqual(locked, [True])
        self.assertEqual(self.methods(), ["network.addIntercept"])

    def test_closing_a_browser_the_replay_does_not_follow_releases_nothing(self):
        network_replay.handle_request_sent(self.stats, self.blocked())
        network_replay.end_test(mock.Mock())
        self.assertEqual(self.methods(), ["network.addIntercept"])
        network_replay.end_test(self.driver)
        self.assertEqual(self.methods(), ["network.addIntercept", "network.provideResponse"])

    def test_the_test_end_answers_what_is_still_held(self):
        network_replay.handle_request_sent(self.stats, self.blocked())
        network_replay.end_test()
        self.assertEqual(self.methods(), ["network.addIntercept", "network.provideResponse"])



class OpenCallTest(unittest.TestCase):
    """A call the recorded run never got an answer to stays open in an ordered replay, then is failed when the run stops."""

    POLL = "https://site.test/socket.io/?t=1"

    def setUp(self):
        process = mock.patch.object(network_replay, "_process", network_replay._ProcessReplay())
        process.start()
        self.addCleanup(process.stop)
        self.sent = []
        self.network = mock.Mock()
        self.network._conn.execute.side_effect = lambda cmd: self.sent.append(next(cmd)) or {"intercept": "i1"}
        self.driver = mock.Mock(network=self.network, caps={"browserName": "chrome"})
        run_script = mock.Mock(side_effect=lambda script, step: {"seen": step["step"] != "expect", "settled": True, "doc": 1000})
        self.stats = {}
        requests = [{"method": "GET", "url": URL, "call": True}, {"method": "GET", "url": self.POLL, "call": True, "unanswered": True}]
        recording = {"responses": [RESPONSE], "requests": requests, "order": ORDER}
        with mock.patch.object(network_replay, "fetch_replay_recording", return_value=recording):
            self.ordered = network_replay.prepare_pages(self.driver, run_script)
            network_replay.arm(self.driver, self.stats, test_running=True, ordered=self.ordered)
        network_replay.handle_request_sent(
            self.stats,
            {"isBlocked": True, "intercepts": ["i1"], "request": {"request": "poll", "method": "GET", "url": self.POLL}},
        )

    def methods(self):
        return [sent["method"] for sent in self.sent]

    def test_stays_open_through_the_test_and_its_turns(self):
        self.ordered.before_command("clickElement")
        self.assertNotIn("poll", [sent["params"].get("request") for sent in self.sent if "params" in sent])

    def test_stays_open_at_the_test_end_so_the_page_retrying_is_not_counted_there(self):
        network_replay.end_test(self.driver)
        self.assertNotIn("network.failRequest", self.methods())

    def test_is_failed_once_when_the_run_stops(self):
        network_replay.stop()
        self.assertEqual(self.sent[-1], {"method": "network.failRequest", "params": {"request": "poll"}})
        network_replay.stop()
        self.assertEqual(self.methods().count("network.failRequest"), 1)


class PrepareIsolatedTest(unittest.TestCase):
    def test_an_order_the_replay_cannot_read_leaves_the_responses_served(self):
        from selenium_devtools import instrumentation

        with mock.patch.object(network_replay, "prepare_pages", side_effect=KeyError("seq")), \
                self.assertLogs("selenium_devtools", level="WARNING") as logs:
            instrumentation._prepare_replay_pages(mock.Mock())
        self.assertIn("responses are replayed without their order", logs.output[0])


if __name__ == "__main__":
    unittest.main()
