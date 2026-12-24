"""Under pytest-xdist the workers write the traces, so the controller writes none and prints theirs."""

import contextlib
import io
import types
import unittest
from unittest import mock

import selenium_devtools as devtools
from selenium_devtools import pytest_plugin, trace_export


def _config(*, plugins=(), **attributes):
    manager = types.SimpleNamespace(hasplugin=lambda name: name in plugins)
    return types.SimpleNamespace(pluginmanager=manager, **attributes)


class _Stop(Exception):
    """Ends `pytest_configure` once the part under test has run."""


class TestParallelTraces(unittest.TestCase):
    def setUp(self):
        self.active = dict(devtools._active)
        self.saved = list(trace_export.saved_paths)

    def tearDown(self):
        devtools._active.clear()
        devtools._active.update(self.active)
        trace_export.saved_paths[:] = self.saved

    def test_a_worker_reports_the_paths_it_saved(self):
        # A first export that failed is tried again by `disable`, whose path counts too.
        trace_export.saved_paths[:] = []
        config = _config(workeroutput={})
        with mock.patch.object(pytest_plugin, "_opted_in", return_value=True), mock.patch.object(
            devtools, "export_trace"
        ) as export, mock.patch.object(
            devtools, "disable", side_effect=lambda: trace_export.saved_paths.append("/out/trace-a.zip")
        ), mock.patch.object(devtools, "get_capturer", return_value=None):
            pytest_plugin.pytest_sessionfinish(types.SimpleNamespace(config=config), 0)
        export.assert_called_once()
        self.assertEqual(
            config.workeroutput, {pytest_plugin._WORKER_TRACES: ["/out/trace-a.zip"]}
        )

    def test_the_controller_prints_them_and_writes_none(self):
        reports = pytest_plugin._WorkerTraces()
        for path in ("/out/trace-a.zip", "/out/trace-b.zip"):
            node = types.SimpleNamespace(workeroutput={pytest_plugin._WORKER_TRACES: [path]})
            reports.pytest_testnodedown(node, None)
        # A worker that crashed has no output.
        reports.pytest_testnodedown(types.SimpleNamespace(), "crashed")
        out = io.StringIO()
        with mock.patch.object(devtools, "_export_trace") as export, mock.patch.object(
            pytest_plugin, "_worker_traces", reports
        ), contextlib.redirect_stdout(out):
            devtools._active.update(trace=True, traced=False)
            pytest_plugin._save_trace(_config(plugins=("dsession",)))
            devtools.export_trace()
        export.assert_not_called()
        self.assertEqual(
            out.getvalue().splitlines(),
            [
                "DevTools trace saved to /out/trace-a.zip",
                "DevTools trace saved to /out/trace-b.zip",
            ],
        )

    def test_a_second_run_in_one_process_forgets_the_paths_of_the_first(self):
        registered = []
        manager = types.SimpleNamespace(
            hasplugin=lambda name: name == "xdist", register=registered.append
        )
        pytest_plugin._worker_traces.paths[:] = ["/out/first-run.zip"]
        with mock.patch.object(pytest_plugin, "_opted_in", return_value=True), mock.patch.multiple(
            pytest_plugin,
            _enabled=False,
            _resolve_enabled=mock.DEFAULT,
            _enable_assertion_pass_hook=mock.Mock(side_effect=_Stop),
        ), self.assertRaises(_Stop):
            pytest_plugin.pytest_configure(types.SimpleNamespace(pluginmanager=manager))
        self.assertEqual(registered, [pytest_plugin._worker_traces])
        self.assertEqual(pytest_plugin._worker_traces.paths, [])


if __name__ == "__main__":
    unittest.main()
