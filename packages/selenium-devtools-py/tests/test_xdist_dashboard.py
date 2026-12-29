"""Under pytest-xdist every worker reports into the dashboard the controller opened, and the controller owns its tree."""

import os
import types
import unittest
from unittest import mock

import selenium_devtools as devtools
from selenium_devtools import backend, lifecycle, pytest_plugin

DASHBOARD = "http://localhost:4100"


def _controller_hands_over():
    node = types.SimpleNamespace(workerinput={})
    pytest_plugin._WorkerTraces().pytest_configure_node(node)
    return node.workerinput


class TestOneDashboardForEveryWorker(unittest.TestCase):
    def setUp(self):
        self.active = dict(devtools._active)
        self.shares = pytest_plugin._shares_dashboard
        env = mock.patch.dict(os.environ)
        env.start()
        self.addCleanup(env.stop)

    def tearDown(self):
        devtools._active.clear()
        devtools._active.update(self.active)
        pytest_plugin._shares_dashboard = self.shares

    def _worker(self, name):
        devtools._active.update(url=DASHBOARD, trace=False)
        os.environ["PYTEST_XDIST_WORKER"] = name
        pytest_plugin._join_dashboard(types.SimpleNamespace(workerinput=_controller_hands_over()))

    def test_a_worker_attaches_and_opens_no_window(self):
        self._worker("gw1")
        self.assertEqual(backend.launch_or_attach(), ("localhost", 4100, None))
        self.assertFalse(lifecycle.auto_open_enabled())

    def test_a_worker_leaves_the_tree_to_the_controller(self):
        self._worker("gw1")
        capturer = mock.Mock()
        pytest_plugin._publish(capturer)
        capturer.send_suites.assert_not_called()

    def test_only_the_first_worker_shows_what_was_collected(self):
        item = types.SimpleNamespace(nodeid="a.py::test_a", location=("a.py", 1, "test_a"))
        for name, sent in (("gw0", 1), ("gw1", 0)):
            self._worker(name)
            capturer = mock.Mock()
            with mock.patch.object(devtools, "get_capturer", return_value=capturer), mock.patch.object(
                pytest_plugin, "_enabled", True
            ), mock.patch.object(pytest_plugin, "_report_passing_assertion_support"), mock.patch.object(
                pytest_plugin, "_registry", pytest_plugin._SuiteRegistry()
            ):
                pytest_plugin.pytest_collection_finish(types.SimpleNamespace(items=[item]))
            self.assertEqual(capturer.send_suites.call_count, sent, name)

    def test_a_run_without_workers_publishes_its_tree(self):
        pytest_plugin._join_dashboard(types.SimpleNamespace())
        capturer = mock.Mock()
        pytest_plugin._publish(capturer)
        capturer.send_suites.assert_called_once()

    def test_a_trace_run_hands_nothing_over(self):
        devtools._active.update(url=DASHBOARD, trace=True)
        self.assertEqual(_controller_hands_over(), {})


if __name__ == "__main__":
    unittest.main()
