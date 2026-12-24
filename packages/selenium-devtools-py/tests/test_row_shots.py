import threading
import unittest
from unittest import mock

from selenium_devtools import instrumentation, row_shots
from selenium_devtools.capturer import SessionCapturer

from wire_contract import RecordingTransport

TEXT = "getElementText"
CLICK = "clickElement"


class Browser:
    """The BiDi side: a shot shows the page as it is when the browser takes it, once ``answer`` is set."""

    def __init__(self):
        self.page = "before"
        self.answer = threading.Event()
        self.answer.set()
        self.asked = threading.Event()
        self.refuses = False
        self.windows = []

    def take(self, window):
        self.windows.append(window)
        self.asked.set()
        self.answer.wait(5)
        if self.refuses:
            raise RuntimeError("unknown command")
        return f"bidi:{self.page}"


class Driver:
    browser = Browser()

    def __init__(self):
        self.session_id = "sess-1"
        self.caps = {"browserName": "chrome"}
        self.classic = 0

    @property
    def current_window_handle(self):
        return self.execute("getCurrentWindowHandle")["value"]

    def get_screenshot_as_base64(self):
        self.classic += 1
        return f"classic:{self.browser.page}"

    def execute(self, command, params=None):
        if command == CLICK:
            self.browser.page = "after"
        return {"value": "window-1" if command == "getCurrentWindowHandle" else f"ok:{command}"}


class RowShotsCase(unittest.TestCase):
    trace = False

    def setUp(self):
        instrumentation.uninstall()
        self.addCleanup(instrumentation.uninstall)
        Driver.browser = self.browser = Browser()
        self.addCleanup(self.browser.answer.set)
        self.shots = None

        def start(_driver, land):
            self.shots = row_shots.RowShots(self.browser.take, land)
            return self.shots

        patcher = mock.patch.object(row_shots, "start", start)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.tx = RecordingTransport()
        instrumentation.install(SessionCapturer(self.tx), Driver)
        self.driver = Driver()

    def rows(self):
        """Each command row as the dashboard ends up with it."""
        rows = {}
        for scope, data in self.tx.sent:
            if scope == "commands":
                rows.update({row["id"]: row for row in data})
            elif scope == "replaceCommand":
                rows[data["command"]["id"]] = data["command"]
        return list(rows.values())

    def pictures(self):
        return [(row["command"], row.get("screenshot")) for row in self.rows()]


class TestAReadDoesNotWaitForItsScreenshot(RowShotsCase):
    def test_a_read_returns_before_its_screenshot_is_answered(self):
        self.browser.answer.clear()
        self.driver.execute(TEXT, {"id": "e1"})
        self.assertEqual(self.driver.classic, 0)
        self.assertNotIn("screenshot", self.rows()[0])
        self.browser.answer.set()
        instrumentation.settle_row_shots()
        self.assertEqual(self.pictures()[0][1], "bidi:before")

    def test_a_click_never_waits_and_the_picture_it_leaves_no_time_for_is_dropped(self):
        self.browser.answer.clear()
        self.driver.execute(TEXT, {"id": "e1"})
        self.assertTrue(self.browser.asked.wait(2))
        self.driver.execute(CLICK, {"id": "e2"})
        self.assertEqual(self.browser.page, "after")
        self.browser.answer.set()
        instrumentation.settle_row_shots()
        self.assertEqual([shot for _, shot in self.pictures()], [None, "bidi:after"])
        self.assertEqual(self.driver.classic, 0)

    def test_a_page_load_keeps_its_picture(self):
        self.browser.answer.clear()
        self.driver.execute("get", {"url": "http://x"})
        self.assertTrue(self.browser.asked.wait(2))
        self.driver.execute(TEXT, {"id": "e1"})
        threading.Timer(0.1, self.browser.answer.set).start()
        self.driver.execute(CLICK, {"id": "e2"})
        instrumentation.settle_row_shots()
        self.assertEqual([shot for _, shot in self.pictures()], ["bidi:before", None, "bidi:after"])

    def test_a_slow_command_keeps_its_picture_too(self):
        self.assertTrue(row_shots.keeps_shot(CLICK, 250))
        self.assertFalse(row_shots.keeps_shot(CLICK, 249))

    def test_reads_that_come_while_one_is_taken_share_the_next(self):
        self.browser.answer.clear()
        self.driver.execute(TEXT, {"id": "e1"})
        self.assertTrue(self.browser.asked.wait(2))
        for _ in range(3):
            self.driver.execute(TEXT, {"id": "e1"})
        self.browser.answer.set()
        instrumentation.settle_row_shots()
        self.assertEqual({shot for _, shot in self.pictures()}, {"bidi:before"})
        self.assertEqual(self.browser.windows, ["window-1"] * 2)

    def test_the_window_is_read_once_until_the_page_can_change(self):
        with mock.patch.object(Driver, "current_window_handle", new_callable=mock.PropertyMock) as handle:
            handle.return_value = "window-1"
            self.driver.execute(TEXT, {"id": "e1"})
            self.driver.execute(TEXT, {"id": "e1"})
            self.assertEqual(handle.call_count, 1)
            self.driver.execute(CLICK, {"id": "e2"})
            self.driver.execute(TEXT, {"id": "e1"})
            self.assertEqual(handle.call_count, 2)
        self.assertNotIn("getCurrentWindowHandle", [name for name, _ in self.pictures()])

    def test_a_quit_waits_for_the_last_screenshot(self):
        self.browser.answer.clear()
        self.driver.execute(TEXT, {"id": "e1"})
        threading.Timer(0.1, self.browser.answer.set).start()
        self.driver.execute("quit")
        self.assertEqual(self.pictures()[0][1], "bidi:before")

    def test_the_screenshot_is_the_recordings_frame(self):
        with mock.patch.object(instrumentation, "_record_screencast_frame") as frame:
            self.driver.execute(TEXT, {"id": "e1"})
            instrumentation.settle_row_shots()
        self.assertEqual([call.args[1] for call in frame.call_args_list], ["bidi:before"])


class TestWhenTheBrowserDoesNotAnswer(RowShotsCase):
    def test_a_refused_first_screenshot_leaves_the_classic_one(self):
        self.browser.refuses = True
        self.driver.execute(TEXT, {"id": "e1"})
        instrumentation.settle_row_shots()
        self.driver.execute(TEXT, {"id": "e1"})
        self.assertEqual([shot for _, shot in self.pictures()], [None, "classic:before"])

    def test_an_unanswered_one_is_given_up_once(self):
        self.browser.answer.clear()
        self.driver.execute(TEXT, {"id": "e1"})
        self.shots.settle(timeout=0.05)
        self.driver.execute(TEXT, {"id": "e1"})
        self.assertEqual([shot for _, shot in self.pictures()], [None, "classic:before"])

    def test_an_open_dialog_never_holds_the_test(self):
        self.browser.answer.clear()
        self.driver.execute(TEXT, {"id": "e1"})
        self.assertTrue(self.browser.asked.wait(2))
        self.shots.dialog_opened({"context": "window-1"})
        self.driver.execute(TEXT, {"id": "e1"})  # under the dialog: no shot is asked for
        self.shots.settle(timeout=0.05)
        self.assertTrue(self.shots.usable)
        self.shots.dialog_closed({"context": "window-1"})
        self.browser.answer.set()
        self.driver.execute(TEXT, {"id": "e1"})
        instrumentation.settle_row_shots()
        self.assertEqual([shot for _, shot in self.pictures()], [None, None, "bidi:before"])

    def test_a_close_reported_before_its_open_leaves_no_dialog(self):
        self.driver.execute(TEXT, {"id": "e1"})
        self.shots.dialog_closed({})
        self.shots.dialog_opened({})
        self.driver.execute(TEXT, {"id": "e1"})
        instrumentation.settle_row_shots()
        self.assertEqual(self.pictures()[-1][1], "bidi:before")


class TestALateScreenshotAndAReplacedRow(unittest.TestCase):
    def test_it_is_taken_once_more_when_a_page_load_replaced_the_page_under_it(self):
        landed = []
        take = mock.Mock(side_effect=[RuntimeError("Cannot find context with specified id"), "NEW PAGE"])
        shots = row_shots.RowShots(take, lambda row, shot: landed.append((row["id"], shot)))
        shots.request({"id": 1, "command": CLICK}, "window-1", keep=True)
        shots.settle()
        self.assertEqual(landed, [(1, "NEW PAGE")])
        self.assertTrue(shots.usable)

    def test_it_lands_on_the_row_that_replaced_the_one_it_was_asked_for(self):
        browser = Browser()
        browser.answer.clear()
        landed = []
        shots = row_shots.RowShots(browser.take, lambda row, shot: landed.append((row["result"], shot)))
        shots.request({"id": 1, "result": "first poll"}, "w")
        self.assertTrue(browser.asked.wait(2))
        with shots.lock:
            shots.replaced({"id": 1, "result": "last poll"})
        browser.answer.set()
        shots.settle()
        self.assertEqual(landed, [("last poll", "bidi:before")])


class TestWhereItStarts(unittest.TestCase):
    def start(self, caps, watched=True, driver=None):
        driver = driver or mock.Mock()
        driver.caps = caps
        with mock.patch.object(row_shots.bidi, "watch_dialogs", return_value=watched):
            return row_shots.start(driver, mock.Mock())

    def test_only_a_desktop_browser_with_bidi_takes_them(self):
        socket = {"webSocketUrl": "ws://x"}
        self.assertIsNotNone(self.start({"browserName": "chrome", "browserVersion": "159.0", **socket}))
        self.assertIsNone(self.start({"browserName": "chrome", "browserVersion": "159.0"}))
        self.assertIsNone(self.start({"browserName": "chrome", "browserVersion": "157.0", **socket}))
        self.assertIsNone(self.start({"browserName": "chrome", "platformName": "Android", **socket}))
        self.assertIsNone(self.start({"browserName": "chrome", "browserVersion": "159.0", **socket}, watched=False))

    def test_closing_the_socket_waits_for_the_last_screenshot(self):
        driver = mock.Mock()
        close = driver.network._conn.close
        shots = self.start({"browserName": "chrome", "webSocketUrl": "ws://x"}, driver=driver)
        with mock.patch.object(shots, "settle", side_effect=lambda: close.assert_not_called()) as settle:
            driver.network._conn.close()
        settle.assert_called_once()
        close.assert_called_once()


if __name__ == "__main__":
    unittest.main()
