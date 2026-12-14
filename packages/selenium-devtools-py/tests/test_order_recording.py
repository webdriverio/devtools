import os
import unittest
from unittest import mock

from selenium_devtools import frames, order_hooks, order_recording, snapshot
from selenium_devtools._contract import ORDER_MARK_EXPRESSION
from selenium_devtools.constants import ENV_RECORD_ORDER

DRIVER = mock.Mock(caps={"browserName": "chrome", "browserVersion": "149.0"})


class ConfigureTest(unittest.TestCase):
    def tearDown(self):
        order_recording.configure(False)

    def test_off_unless_asked(self):
        with mock.patch.dict(os.environ, {}, clear=True):
            order_recording.configure()
        self.assertFalse(order_recording.records_order())

    def test_the_environment_switches_it_on(self):
        with mock.patch.dict(os.environ, {ENV_RECORD_ORDER: "true"}):
            order_recording.configure()
        self.assertTrue(order_recording.records_order())

    def test_an_explicit_false_wins_over_the_environment(self):
        with mock.patch.dict(os.environ, {ENV_RECORD_ORDER: "1"}):
            order_recording.configure(False)
        self.assertFalse(order_recording.records_order())

    def test_the_collector_source_carries_the_prelude_only_when_recording(self):
        self.assertEqual(order_recording.with_order_recording("src"), "src")
        order_recording.configure(True)
        self.assertEqual(order_recording.with_order_recording("src"), "var __wdioRecordOrder = true;\nsrc")

    def test_the_collector_read_from_disk_is_switched_on_too(self):
        order_recording.configure(True)
        with mock.patch("builtins.open", mock.mock_open(read_data="bundle")):
            source = snapshot.collector_source_text("/collector.js")
        self.assertIn("var __wdioRecordOrder = true;\nbundle", source)


class MarkTest(unittest.TestCase):
    def test_reads_the_page_place(self):
        run = mock.Mock(return_value={"doc": 1000, "seq": 3})
        self.assertEqual(order_recording.read_order_mark(DRIVER, run), {"doc": 1000, "seq": 3})
        run.assert_called_once_with(ORDER_MARK_EXPRESSION)

    def test_an_answer_that_is_not_a_place_leaves_the_command_unplaced(self):
        self.assertIsNone(order_recording.read_order_mark(DRIVER, mock.Mock(return_value=None)))
        self.assertIsNone(order_recording.read_order_mark(DRIVER, mock.Mock(return_value={"doc": 1, "seq": "3"})))

    def test_a_page_that_cannot_answer_leaves_the_command_unplaced(self):
        self.assertIsNone(order_recording.read_order_mark(DRIVER, mock.Mock(side_effect=RuntimeError("no window"))))

    def test_alert_commands_are_not_marked(self):
        self.assertFalse(order_recording.marks_command("w3cAcceptAlert"))
        self.assertTrue(order_recording.marks_command("clickElement"))

    def test_the_row_carries_its_place(self):
        row = frames.command_log(
            command="clickElement", args=[], timestamp=2, start_time=1, call_source=None, command_id=0,
            page_seq={"doc": 1000, "seq": 3},
        )
        self.assertEqual(row["pageSeq"], {"doc": 1000, "seq": 3})
        self.assertNotIn("pageSeq", frames.command_log(
            command="clickElement", args=[], timestamp=2, start_time=1, call_source=None, command_id=0,
        ))

    def test_a_drain_hands_over_its_order_events(self):
        event = {"doc": 1000, "seq": 1, "t": 5, "kind": "timer"}
        self.assertEqual(order_recording.order_events_of({"orderEvents": [event, "junk"]}), [event])
        self.assertEqual(order_recording.order_events_of(None), [])


class HooksTest(unittest.TestCase):
    def setUp(self):
        order_recording.configure(True)
        self.addCleanup(order_recording.configure, False)
        self.run_script = mock.Mock(return_value={"doc": 1000, "seq": 2})
        self.driver = mock.Mock(caps={"browserName": "chrome", "browserVersion": "149.0"})

    def test_a_test_command_is_placed(self):
        with mock.patch.object(order_hooks.network_replay, "ordered_replay", return_value=None):
            place = order_hooks.before_command(self.driver, "clickElement", False, self.run_script, has_page=True)
        self.assertEqual(place.page_seq, {"doc": 1000, "seq": 2})

    def test_a_poll_inside_a_wait_is_not_placed(self):
        with mock.patch.object(order_hooks.network_replay, "ordered_replay", return_value=None):
            self.assertIsNone(order_hooks.before_command(self.driver, "findElement", True, self.run_script, has_page=True).page_seq)
        self.run_script.assert_not_called()

    def test_nothing_is_read_without_a_page_collector(self):
        with mock.patch.object(order_hooks.network_replay, "ordered_replay", return_value=None):
            self.assertIsNone(order_hooks.before_command(self.driver, "clickElement", False, self.run_script, has_page=False).page_seq)
        self.run_script.assert_not_called()

    def test_a_replay_releases_before_a_command_and_while_a_wait_polls(self):
        ordered = mock.Mock()
        with mock.patch.object(order_hooks.network_replay, "ordered_replay", return_value=ordered):
            order_hooks.before_command(self.driver, "clickElement", False, self.run_script, has_page=True)
            order_hooks.before_command(self.driver, "findElement", True, self.run_script, has_page=True)
        self.assertEqual(ordered.before_command.call_args.args[0], "clickElement")
        ordered.while_waiting.assert_called_once_with()

    def test_a_test_script_lets_its_own_requests_through_while_it_runs(self):
        ordered = mock.Mock()
        with mock.patch.object(order_hooks.network_replay, "ordered_replay", return_value=ordered):
            order_hooks.before_command(self.driver, "w3cExecuteScriptAsync", False, self.run_script, has_page=True)
            order_hooks.after_command(self.driver, "w3cExecuteScriptAsync", False, self.run_script, has_page=True)
        self.assertEqual(ordered.pass_through.call_args_list, [mock.call(True), mock.call(False)])

    def test_a_script_polled_in_a_wait_lets_its_own_requests_through_too(self):
        ordered = mock.Mock()
        with mock.patch.object(order_hooks.network_replay, "ordered_replay", return_value=ordered):
            order_hooks.before_command(self.driver, "w3cExecuteScriptAsync", True, self.run_script, has_page=True)
            order_hooks.after_command(self.driver, "w3cExecuteScriptAsync", False, self.run_script, has_page=True)
        ordered.while_waiting.assert_called_once_with()
        self.assertEqual(ordered.pass_through.call_args_list, [mock.call(True), mock.call(False)])

    def test_a_command_that_blocks_in_the_browser_gets_what_is_ready_first(self):
        ordered = mock.Mock()
        with mock.patch.object(order_hooks.network_replay, "ordered_replay", return_value=ordered):
            order_hooks.before_command(self.driver, "findElement", False, self.run_script, has_page=True)
            ordered.release_ready_in_window.assert_not_called()
            order_hooks.note_timeouts(self.driver, "setTimeouts", {"implicit": 5000})
            order_hooks.before_command(self.driver, "findElement", False, self.run_script, has_page=True)
            order_hooks.before_command(self.driver, "w3cExecuteScriptAsync", False, self.run_script, has_page=True)
            order_hooks.before_command(self.driver, "w3cExecuteScript", False, self.run_script, has_page=True)
        # A plain script reads the page at its recorded place: only the waiting forms get the early release.
        self.assertEqual(ordered.release_ready_in_window.call_count, 2)

    def test_an_implicit_wait_set_in_the_capabilities_counts_until_set_timeouts_overrides_it(self):
        driver = mock.Mock(capabilities={"browserName": "chrome", "timeouts": {"implicit": 3000, "script": 30000}})
        ordered = mock.Mock()
        with mock.patch.object(order_hooks.network_replay, "ordered_replay", return_value=ordered):
            order_hooks.before_command(driver, "findElement", False, self.run_script, has_page=True)
            self.assertEqual(ordered.release_ready_in_window.call_count, 1)
            order_hooks.note_timeouts(driver, "setTimeouts", {"implicit": 0})
            order_hooks.before_command(driver, "findElement", False, self.run_script, has_page=True)
        self.assertEqual(ordered.release_ready_in_window.call_count, 1)

    def test_a_command_that_waited_on_the_page_records_where_it_returned(self):
        with mock.patch.object(order_hooks.network_replay, "ordered_replay", return_value=None):
            self.assertEqual(
                order_hooks.after_command(self.driver, "w3cExecuteScriptAsync", False, self.run_script, has_page=True),
                {"doc": 1000, "seq": 2},
            )
            self.assertIsNone(order_hooks.after_command(self.driver, "w3cExecuteScript", False, self.run_script, True))
            self.assertIsNone(order_hooks.after_command(self.driver, "findElement", False, self.run_script, True))
            order_hooks.note_timeouts(self.driver, "setTimeouts", {"implicit": 2000})
            self.assertEqual(
                order_hooks.after_command(self.driver, "findElement", False, self.run_script, True), {"doc": 1000, "seq": 2}
            )
            self.assertIsNone(order_hooks.after_command(self.driver, "findElement", True, self.run_script, True))

    def test_a_browser_the_replay_does_not_follow_releases_nothing(self):
        ordered = mock.Mock()
        ordered.follows.return_value = False
        with mock.patch.object(order_hooks.network_replay, "ordered_replay", return_value=ordered):
            order_hooks.before_command(self.driver, "clickElement", False, self.run_script, has_page=True)
        ordered.before_command.assert_not_called()

    def test_an_alert_command_runs_no_page_call_at_all(self):
        ordered = mock.Mock()
        with mock.patch.object(order_hooks.network_replay, "ordered_replay", return_value=ordered):
            self.assertIsNone(order_hooks.before_command(self.driver, "w3cGetAlertText", True, self.run_script, has_page=True).page_seq)
            self.assertIsNone(order_hooks.before_command(self.driver, "w3cAcceptAlert", False, self.run_script, has_page=True).page_seq)
        ordered.while_waiting.assert_not_called()
        ordered.before_command.assert_not_called()
        self.run_script.assert_not_called()

    def test_a_replay_that_throws_never_breaks_the_command(self):
        ordered = mock.Mock()
        ordered.before_command.side_effect = RuntimeError("gone")
        with mock.patch.object(order_hooks.network_replay, "ordered_replay", return_value=ordered):
            place = order_hooks.before_command(self.driver, "clickElement", False, self.run_script, has_page=True)
        self.assertEqual(place.page_seq, {"doc": 1000, "seq": 2})



class WaitPlacementTest(unittest.TestCase):
    def setUp(self):
        from selenium_devtools import instrumentation, wait_tracking
        from selenium_devtools.capturer import SessionCapturer

        from wire_contract import RecordingTransport

        instrumentation.uninstall()
        self.tx = RecordingTransport()
        self.place = mock.Mock(return_value={"doc": 1000, "seq": 2})
        self.end = mock.Mock(return_value={"doc": 1000, "seq": 5})
        wait_tracking.install(SessionCapturer(self.tx), lambda: (), place_wait=self.place, end_wait=self.end)
        self.addCleanup(wait_tracking.uninstall)

    def test_a_top_level_wait_is_placed_and_keeps_its_place_when_it_ends(self):
        from selenium.webdriver.support.wait import WebDriverWait

        driver = mock.Mock()
        WebDriverWait(driver, 1).until(lambda d: WebDriverWait(d, 1).until(lambda _: True))
        self.place.assert_called_once()
        rows = [d for s, d in self.tx.sent if s == "commands"] + [
            [d["command"]] for s, d in self.tx.sent if s == "replaceCommand"
        ]
        outer = [row for batch in rows for row in batch if "parentId" not in row]
        self.assertTrue(outer)
        self.assertTrue(all(row["pageSeq"] == {"doc": 1000, "seq": 2} for row in outer))
        # Its finished row also says where the page was when it returned, read once for the placed outer wait.
        self.assertEqual(outer[-1]["pageSeqEnd"], {"doc": 1000, "seq": 5})
        self.end.assert_called_once()
        nested = [row for batch in rows for row in batch if "parentId" in row]
        self.assertTrue(nested)
        self.assertTrue(all("pageSeq" not in row for row in nested))

    def test_a_wait_on_an_element_is_placed_for_the_elements_driver(self):
        from selenium_devtools import instrumentation

        class Driver:
            def execute_script(self, *args):
                return None

        driver = Driver()
        class Element:
            parent = driver

        element = Element()
        self.assertIs(instrumentation._wait_driver(mock.Mock(_driver=element)), driver)
        self.assertIs(instrumentation._wait_driver(mock.Mock(_driver=driver)), driver)

    def test_an_alert_wait_runs_no_page_call(self):
        from selenium.webdriver.support import expected_conditions as EC
        from selenium.webdriver.support.wait import WebDriverWait

        driver = mock.Mock()
        driver.switch_to.alert = mock.Mock()
        WebDriverWait(driver, 1).until(EC.alert_is_present())
        self.place.assert_not_called()

    def test_alert_is_present_in_a_test_name_does_not_skip_placing(self):
        from selenium.webdriver.support.wait import WebDriverWait

        def test_alert_is_present():
            WebDriverWait(mock.Mock(), 1).until(lambda d: True)

        test_alert_is_present()
        self.place.assert_called_once()



class RowStartsAfterReleaseTest(unittest.TestCase):
    """A replayed command's row starts once what the replay released before it is done, as the command did in the
    recorded run; otherwise an answer released before it lands inside its span, and Compare reads an order change."""

    def setUp(self):
        from selenium_devtools import instrumentation
        from selenium_devtools.capturer import SessionCapturer

        from wire_contract import RecordingTransport

        class Driver:
            session_id = None
            caps = {"browserName": "chrome"}

            def execute(self, command, params=None):
                return {"value": None}

        instrumentation.uninstall()
        self.tx = RecordingTransport()
        instrumentation.install(SessionCapturer(self.tx), Driver)
        self.addCleanup(instrumentation.uninstall)
        self.driver = Driver()

    def test_the_row_starts_after_the_release(self):
        import time

        from selenium_devtools.utils import now_ms

        released_at = []
        ordered = mock.Mock()

        def release(_command, on_placed=None):
            time.sleep(0.03)
            released_at.append(now_ms())
            if on_placed:
                on_placed()

        ordered.before_command.side_effect = release
        with mock.patch.object(order_hooks.network_replay, "ordered_replay", return_value=ordered):
            self.driver.execute("clickElement", {"id": "e1"})
        row = next(d for s, d in self.tx.sent if s == "commands")[0]
        self.assertGreaterEqual(row["startTime"], released_at[0])


if __name__ == "__main__":
    unittest.main()
