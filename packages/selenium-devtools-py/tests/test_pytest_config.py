"""The pytest plugin's config surface: CLI flags, ini options, env fallback.

The precedence matrix runs against a stand-in config, because it is pure logic.
What a stand-in cannot prove — that the options register at all, that
`addini(default=None)` really yields None for an unset option, and that pytest's
own `-o` override reaches us — is checked by running real pytest in a subprocess.
"""

from __future__ import annotations

import io
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import textwrap
import types
import unittest
from contextlib import redirect_stdout
from unittest import mock

from selenium_devtools import pytest_plugin as plugin

SRC = str(pathlib.Path(__file__).resolve().parents[1] / "src")
_DEVTOOLS_ENV = ("DEVTOOLS_ENABLE", "DEVTOOLS_PORT", "DEVTOOLS_TRACE")


class _Config:
    """pytest's `config`, reduced to what the resolvers ask of it.

    Both accessors return None for "not given", which is what registering every
    option with `default=None` buys — and the whole reason a precedence chain is
    expressible rather than three sources ORed together.
    """

    pluginmanager = types.SimpleNamespace(hasplugin=lambda _name: False)

    def __init__(self, options=None, ini=None, overrides=()):
        self._options = dict(options or {})
        # `-o name=value`: pytest folds it into `getini` and keeps the raw list.
        self._ini = {**(ini or {}), **dict(overrides)}
        self._options.setdefault(
            "override_ini", [f"{name}={value}" for name, value in overrides]
        )

    def getoption(self, name, default=None):
        return self._options.get(name, default)

    def getini(self, name):
        return self._ini.get(name)


class ResolveEnabledTest(unittest.TestCase):
    def setUp(self):
        patcher = mock.patch.dict(os.environ, {}, clear=False)
        patcher.start()
        self.addCleanup(patcher.stop)
        for name in _DEVTOOLS_ENV:
            os.environ.pop(name, None)

    def test_nothing_anywhere_stays_inert(self):
        # Installing the package must never change how an existing suite behaves.
        self.assertFalse(plugin._resolve_enabled(_Config()))

    def test_the_cli_flag_enables(self):
        self.assertTrue(plugin._resolve_enabled(_Config({"--devtools": True})))

    def test_the_ini_option_enables(self):
        self.assertTrue(plugin._resolve_enabled(_Config(ini={"devtools": True})))

    def test_the_environment_still_enables(self):
        # CI and the pnpm demo scripts use these; removing them breaks setups
        # that already exist.
        for name in ("DEVTOOLS_ENABLE", "DEVTOOLS_PORT"):
            with self.subTest(env=name):
                os.environ.pop("DEVTOOLS_ENABLE", None)
                os.environ.pop("DEVTOOLS_PORT", None)
                os.environ[name] = "1"
                self.assertTrue(plugin._resolve_enabled(_Config()))

    def test_asking_for_a_trace_is_asking_for_capture(self):
        self.assertTrue(plugin._resolve_enabled(_Config({"--devtools-trace": True})))
        self.assertTrue(plugin._resolve_enabled(_Config(ini={"devtools_trace": True})))

    def test_the_trace_env_var_alone_does_not_enable(self):
        # It is a mode fallback a user may have exported for their own scripts;
        # reading it as an opt-in captures pytest runs nobody asked for.
        os.environ["DEVTOOLS_TRACE"] = "1"
        self.assertFalse(plugin._resolve_enabled(_Config()))

    def test_collect_only_captures_nothing(self):
        # Nothing runs, so opting in would launch a backend and leave a dashboard
        # window sitting empty for a run that never happened.
        for source in ({"--devtools": True}, {"--devtools-trace": True}):
            with self.subTest(source=source):
                config = _Config({**source, "--collect-only": True})
                self.assertFalse(plugin._resolve_enabled(config))
        os.environ["DEVTOOLS_ENABLE"] = "1"
        self.assertFalse(
            plugin._resolve_enabled(_Config({"--collect-only": True}))
        )
        self.assertFalse(
            plugin._resolve_enabled(
                _Config({"--collect-only": True}, {"devtools": True})
            )
        )

    def test_the_cli_beats_an_ini_that_says_no(self):
        self.assertTrue(
            plugin._resolve_enabled(
                _Config({"--devtools": True}, {"devtools": False})
            )
        )

    def test_an_ini_that_says_no_beats_the_environment(self):
        os.environ["DEVTOOLS_ENABLE"] = "1"
        self.assertFalse(plugin._resolve_enabled(_Config(ini={"devtools": False})))

    def test_a_trace_ini_that_says_no_leaves_the_environment_to_answer(self):
        # `devtools_trace = false` picks a MODE; it is not a refusal to capture.
        os.environ["DEVTOOLS_ENABLE"] = "1"
        self.assertTrue(
            plugin._resolve_enabled(_Config(ini={"devtools_trace": False}))
        )


class ResolveTraceTest(unittest.TestCase):
    def test_undecided_is_none_so_enable_reads_the_environment(self):
        # The env layer lives in `enable()`; duplicating it here would give
        # DEVTOOLS_TRACE two readers that could disagree.
        self.assertIsNone(plugin._resolve_trace(_Config()))

    def test_the_cli_flag_selects_trace_mode(self):
        self.assertTrue(plugin._resolve_trace(_Config({"--devtools-trace": True})))

    def test_the_ini_option_selects_it(self):
        self.assertTrue(plugin._resolve_trace(_Config(ini={"devtools_trace": True})))

    def test_an_ini_that_says_no_is_an_answer_not_a_shrug(self):
        self.assertIs(plugin._resolve_trace(_Config(ini={"devtools_trace": False})), False)


class ResolveTracePolicyTest(unittest.TestCase):
    """A retention policy is a string, so it must not go through the boolean
    ini reader — that would hand `enable()` the word "True"."""

    def test_undecided_is_none_so_enable_reads_the_environment(self):
        self.assertIsNone(plugin._resolve_trace_policy(_Config()))

    def test_the_cli_flag_carries_the_value(self):
        config = _Config({"--devtools-trace-policy": "retain-on-failure"})
        self.assertEqual(
            plugin._resolve_trace_policy(config), "retain-on-failure"
        )

    def test_the_ini_option_carries_the_value_not_a_bool(self):
        config = _Config(ini={"devtools_trace_policy": "retain-on-failure"})
        self.assertEqual(
            plugin._resolve_trace_policy(config), "retain-on-failure"
        )

    def test_naming_a_policy_selects_trace_mode(self):
        # It means nothing in live mode, so it selects the mode rather than
        # being silently ignored.
        for source in (
            _Config({"--devtools-trace-policy": "retain-on-failure"}),
            _Config(ini={"devtools_trace_policy": "retain-on-failure"}),
        ):
            with self.subTest(source=source):
                self.assertTrue(plugin._resolve_trace(source))
                self.assertTrue(plugin._resolve_enabled(source))

    def test_granularity_also_selects_trace_mode_and_opts_in(self):
        for source in (
            _Config({"--devtools-trace-granularity": "test"}),
            _Config(ini={"devtools_trace_granularity": "test"}),
        ):
            with self.subTest(source=source):
                self.assertEqual(
                    plugin._resolve_trace_granularity(source), "test"
                )
                self.assertTrue(plugin._resolve_trace(source))
                self.assertTrue(plugin._resolve_enabled(source))

    def test_an_unset_granularity_is_none(self):
        self.assertIsNone(plugin._resolve_trace_granularity(_Config()))

    def test_collect_only_still_wins(self):
        config = _Config(
            {"--devtools-trace-policy": "retain-on-failure", "--collect-only": True}
        )
        self.assertFalse(plugin._resolve_enabled(config))


class ExplicitTraceFalseTest(unittest.TestCase):
    """An explicit `devtools_trace = false` beats a policy or granularity that
    only implies trace mode at the same level or below; the CLI (flags and `-o`)
    outranks the ini file. Without this a committed policy pinned the run to
    trace mode even under `-o devtools_trace=false`."""

    POLICY = {"devtools_trace_policy": "retain-on-failure",
              "devtools_trace_granularity": "test"}

    def setUp(self):
        patcher = mock.patch.dict(os.environ, {}, clear=False)
        patcher.start()
        self.addCleanup(patcher.stop)
        for name in _DEVTOOLS_ENV:
            os.environ.pop(name, None)

    def test_an_ini_false_beats_an_ini_policy(self):
        config = _Config(ini={"devtools_trace": False, **self.POLICY})
        self.assertIs(plugin._resolve_trace(config), False)

    def test_a_cli_false_beats_an_ini_policy(self):
        config = _Config(
            {"--devtools": True},
            ini={"devtools_trace": True, **self.POLICY},
            overrides=[("devtools_trace", False)],
        )
        self.assertIs(plugin._resolve_trace(config), False)
        self.assertTrue(plugin._resolve_enabled(config))

    def test_a_cli_false_beats_a_cli_policy_flag(self):
        config = _Config(
            {"--devtools-trace-policy": "on"}, overrides=[("devtools_trace", False)]
        )
        self.assertIs(plugin._resolve_trace(config), False)

    def test_a_cli_policy_beats_an_ini_false(self):
        for config in (
            _Config({"--devtools-trace-policy": "on"}, {"devtools_trace": False}),
            _Config(ini={"devtools_trace": False},
                    overrides=[("devtools_trace_granularity", "test")]),
        ):
            with self.subTest(config=config):
                self.assertTrue(plugin._resolve_trace(config))
                self.assertTrue(plugin._resolve_enabled(config))

    def test_the_cli_trace_flag_still_wins_over_everything(self):
        config = _Config({"--devtools-trace": True},
                         overrides=[("devtools_trace", False)])
        self.assertTrue(plugin._resolve_trace(config))

    def test_a_policy_left_without_trace_mode_does_not_opt_in(self):
        config = _Config(ini={"devtools_trace": False, **self.POLICY})
        self.assertFalse(plugin._resolve_enabled(config))

    def test_the_unused_policy_is_reported(self):
        config = _Config(ini={"devtools_trace": False, **self.POLICY})
        with self.assertLogs(plugin._log, level="WARNING") as logs:
            plugin._warn_if_trace_settings_unused(config, False)
        self.assertEqual(len(logs.output), 1)
        self.assertIn(
            "devtools_trace_policy and devtools_trace_granularity", logs.output[0]
        )

    def test_nothing_is_reported_when_nothing_was_dropped(self):
        for config, trace in (
            (_Config(ini={"devtools_trace": False}), False),
            (_Config(ini=self.POLICY), True),
        ):
            with self.subTest(trace=trace), \
                    mock.patch.object(plugin._log, "warning") as warning:
                plugin._warn_if_trace_settings_unused(config, trace)
            warning.assert_not_called()


class ConfigureResolvesOnceTest(unittest.TestCase):
    """Most hooks are handed no `config`, so the answer has to be cached."""

    def setUp(self):
        self._was = plugin._enabled
        self.addCleanup(lambda: setattr(plugin, "_enabled", self._was))

    def test_opted_in_reports_what_configure_resolved(self):
        plugin._enabled = False
        with mock.patch.object(plugin, "_resolve_enabled", return_value=True), \
                mock.patch.object(plugin, "_enable_assertion_pass_hook"), \
                mock.patch.object(plugin, "_configure_rerun"), \
                mock.patch.object(plugin.devtools, "enable", return_value=None), \
                mock.patch.object(plugin.devtools, "dashboard_url", return_value=None):
            plugin.pytest_configure(_Config())

        self.assertTrue(plugin._opted_in())

    def test_the_policy_reaches_enable(self):
        with mock.patch.object(plugin, "_resolve_enabled", return_value=True), \
                mock.patch.object(plugin, "_resolve_trace", return_value=True), \
                mock.patch.object(
                    plugin, "_resolve_trace_policy", return_value="retain-on-failure"
                ), \
                mock.patch.object(plugin, "_enable_assertion_pass_hook"), \
                mock.patch.object(plugin, "_configure_rerun"), \
                mock.patch.object(plugin.devtools, "enable", return_value=None) as enable, \
                mock.patch.object(plugin.devtools, "dashboard_url", return_value=None):
            plugin.pytest_configure(_Config())

        enable.assert_called_once_with(
            trace=True,
            trace_policy="retain-on-failure",
            trace_granularity=None,
            trace_resources=None,
            mask_inputs=None,
            mask_selectors=None,
            secrets=None,
            record_order=None,
            mcp=None,
            parallel=None, watch=None,
        )

    def test_only_a_live_run_names_a_dashboard_to_visit(self):
        for trace, printed in ((False, "dashboard live at http://localhost:3000"), (True, "")):
            with self.subTest(trace=trace), \
                    mock.patch.object(plugin, "_resolve_enabled", return_value=True), \
                    mock.patch.object(plugin, "_enable_assertion_pass_hook"), \
                    mock.patch.object(plugin, "_configure_rerun"), \
                    mock.patch.object(plugin.devtools, "enable", return_value=object()), \
                    mock.patch.object(plugin.devtools, "trace_enabled", return_value=trace), \
                    mock.patch.object(plugin.devtools, "mcp_enabled", return_value=False), \
                    mock.patch.object(
                        plugin.devtools, "dashboard_url", return_value="http://localhost:3000"
                    ), \
                    redirect_stdout(io.StringIO()) as out:
                plugin.pytest_configure(_Config())
            self.assertEqual(out.getvalue().strip().replace("[devtools] ", ""), printed)

    def test_a_run_that_did_not_opt_in_leaves_every_hook_inert(self):
        plugin._enabled = True
        with mock.patch.object(plugin, "_resolve_enabled", return_value=False), \
                mock.patch.object(plugin.devtools, "enable") as enable:
            plugin.pytest_configure(_Config())

        self.assertFalse(plugin._opted_in())
        enable.assert_not_called()

    def test_the_resolved_mode_is_what_enable_is_asked_for(self):
        with mock.patch.object(plugin, "_resolve_enabled", return_value=True), \
                mock.patch.object(plugin, "_resolve_trace", return_value=True), \
                mock.patch.object(plugin, "_enable_assertion_pass_hook"), \
                mock.patch.object(plugin, "_configure_rerun"), \
                mock.patch.object(plugin.devtools, "enable", return_value=None) as enable, \
                mock.patch.object(plugin.devtools, "dashboard_url", return_value=None):
            plugin.pytest_configure(_Config())

        enable.assert_called_once_with(
            trace=True, trace_policy=None, trace_granularity=None,
            trace_resources=None, mask_inputs=None, mask_selectors=None,
            secrets=None, record_order=None, mcp=None, parallel=None, watch=None,
        )

    def test_a_policy_dropped_by_an_explicit_false_is_reported_once(self):
        config = _Config(ini={"devtools_trace": False,
                              "devtools_trace_policy": "retain-on-failure"})
        with mock.patch.object(plugin, "_resolve_enabled", return_value=True), \
                mock.patch.object(plugin, "_enable_assertion_pass_hook"), \
                mock.patch.object(plugin, "_configure_rerun"), \
                mock.patch.object(plugin.devtools, "enable", return_value=None) as enable, \
                mock.patch.object(plugin.devtools, "dashboard_url", return_value=None), \
                self.assertLogs(plugin._log, level="WARNING") as logs:
            plugin.pytest_configure(config)

        self.assertEqual(len(logs.output), 1)
        enable.assert_called_once_with(
            trace=False, trace_policy="retain-on-failure", trace_granularity=None,
            trace_resources=None, mask_inputs=None, mask_selectors=None,
            secrets=None, record_order=None, mcp=None, parallel=None, watch=None,
        )


class EmptyRunTest(unittest.TestCase):
    """`configure` opens the window before collection, so a run that collects
    nothing has to undo it — otherwise `sessionfinish` parks on an empty
    dashboard and a mistyped path blocks the terminal."""

    def setUp(self):
        self._was = plugin._enabled
        self.addCleanup(lambda: setattr(plugin, "_enabled", self._was))
        plugin._enabled = True

    def test_collecting_nothing_tears_the_run_down(self):
        with mock.patch.object(plugin.devtools, "disable") as disable:
            plugin.pytest_collection_finish(mock.Mock(items=[]))

        disable.assert_called_once()
        self.assertFalse(plugin._opted_in())

    def test_a_teardown_that_throws_never_fails_the_run(self):
        with mock.patch.object(plugin.devtools, "disable", side_effect=OSError("x")):
            plugin.pytest_collection_finish(mock.Mock(items=[]))

        self.assertFalse(plugin._opted_in())

    def test_a_run_with_tests_is_left_alone(self):
        item = mock.Mock(nodeid="t.py::a", location=("t.py", 1, "a"))
        with mock.patch.object(plugin.devtools, "disable") as disable, \
                mock.patch.object(plugin.devtools, "get_capturer", return_value=None):
            plugin.pytest_collection_finish(mock.Mock(items=[item]))

        disable.assert_not_called()
        self.assertTrue(plugin._opted_in())


def _pytest_available() -> bool:
    try:
        import pytest  # noqa: F401
    except ImportError:
        return False
    return True


@unittest.skipUnless(_pytest_available(), "needs pytest to drive a real config")
class RealPytestTest(unittest.TestCase):
    """What a stand-in config cannot prove: that the options exist."""

    @classmethod
    def setUpClass(cls):
        cls._dir = tempfile.TemporaryDirectory()
        d = pathlib.Path(cls._dir.name)
        (d / "test_probe.py").write_text("def test_one():\n    assert True\n")
        # These cases opt capture in, and a real opt-in spawns a backend and a
        # dashboard window that outlive the child. Only resolution is asserted.
        (d / "conftest.py").write_text(
            textwrap.dedent(
                """
                import selenium_devtools as devtools
                from selenium_devtools import pytest_plugin as plugin

                devtools.enable = lambda *args, **kwargs: None

                def pytest_configure(config):
                    print(f"RESOLVED={plugin._resolve_enabled(config)}"
                          f",{plugin._resolve_trace(config)}")
                """
            )
        )
        cls._path = d

    @classmethod
    def tearDownClass(cls):
        cls._dir.cleanup()

    def _run(self, *args, ini="[pytest]\n", env=None):
        (self._path / "pytest.ini").write_text(ini)
        environ = {k: v for k, v in os.environ.items() if k not in _DEVTOOLS_ENV}
        environ["PYTHONPATH"] = SRC
        environ.update(env or {})
        out = subprocess.run(
            [sys.executable, "-m", "pytest", "-p", "no:cacheprovider", "-q", "-s",
             *args, "test_probe.py"],
            cwd=self._path, env=environ, capture_output=True, text=True,
        )
        for line in (out.stdout + out.stderr).splitlines():
            if line.startswith("RESOLVED="):
                return line[len("RESOLVED="):].split(",")
        self.fail(f"no resolution reported:\n{out.stdout}\n{out.stderr}")

    def test_the_flags_are_registered_and_documented(self):
        out = subprocess.run(
            [sys.executable, "-m", "pytest", "-p", "no:cacheprovider", "--help"],
            cwd=self._path, env={**os.environ, "PYTHONPATH": SRC},
            capture_output=True, text=True,
        ).stdout

        self.assertIn("--devtools", out)
        self.assertIn("--devtools-trace", out)
        # Undiscoverable is the whole complaint in #339; `pytest --help` showing
        # nothing is what an env var could never fix.
        self.assertIn("devtools_trace (bool)", out)

    def test_an_unset_ini_option_really_reads_as_none(self):
        # addini(default=None). Were it pytest's usual `False`, an unset option
        # would look like an explicit no and shut the env layer out.
        self.assertEqual(self._run(env={"DEVTOOLS_ENABLE": "1"}), ["True", "None"])

    def test_the_ini_options_parse_as_booleans(self):
        self.assertEqual(
            self._run(ini="[pytest]\ndevtools_trace = true\n"), ["True", "True"]
        )

    def test_collect_only_does_not_start_a_backend(self):
        self.assertEqual(self._run("--collect-only", "--devtools")[0], "False")

    def test_pytests_own_override_switches_it_off_for_one_run(self):
        # Why there is no --no-devtools: pytest already ships the spelling.
        self.assertEqual(
            self._run("-o", "devtools=false", ini="[pytest]\ndevtools = true\n"),
            ["False", "None"],
        )

    def test_a_cli_false_beats_a_committed_policy(self):
        # Getting a live run used to take clearing all three on the command line.
        ini = ("[pytest]\ndevtools_trace = true\n"
               "devtools_trace_policy = retain-on-failure\n"
               "devtools_trace_granularity = test\n")
        self.assertEqual(
            self._run("--devtools", "-o", "devtools_trace=false", ini=ini),
            ["True", "False"],
        )


EXAMPLE_CONFTEST = (
    pathlib.Path(__file__).resolve().parents[3]
    / "examples" / "selenium-py" / "pytest" / "conftest.py"
)


@unittest.skipUnless(_pytest_available(), "needs pytest to drive a real config")
@unittest.skipUnless(EXAMPLE_CONFTEST.is_file(), "needs the repo's examples/")
class ExampleConftestTest(unittest.TestCase):
    """`pnpm demo:python:pytest` is live; DEVTOOLS_MODE=trace makes its conftest
    hand the plugin trace mode. Asserted at `enable()`, which only the plugin's
    own `pytest_configure` calls, so hook order is covered too."""

    def setUp(self):
        self._dir = tempfile.TemporaryDirectory()
        self.addCleanup(self._dir.cleanup)
        root = pathlib.Path(self._dir.name)
        (root / "pytest.ini").write_text("[pytest]\ndevtools = true\n")
        (root / "conftest.py").write_text(EXAMPLE_CONFTEST.read_text())
        sub = root / "probe"
        sub.mkdir()
        (sub / "test_probe.py").write_text("def test_one():\n    assert True\n")
        (sub / "conftest.py").write_text(
            textwrap.dedent(
                """
                import json

                import selenium_devtools as devtools

                def _enable(**kwargs):
                    print("ENABLE=" + json.dumps(kwargs))

                devtools.enable = _enable
                """
            )
        )
        self._root = root

    def _enable_kwargs(self, *args, env=None):
        environ = {
            k: v for k, v in os.environ.items()
            if not k.startswith("DEVTOOLS_")
        }
        environ["PYTHONPATH"] = SRC
        environ.update(env or {})
        out = subprocess.run(
            [sys.executable, "-m", "pytest", "-p", "no:cacheprovider", "-q", "-s",
             *args, "probe"],
            cwd=self._root, env=environ, capture_output=True, text=True,
        )
        for line in (out.stdout + out.stderr).splitlines():
            if line.startswith("ENABLE="):
                return json.loads(line[len("ENABLE="):])
        self.fail(f"enable() never called:\n{out.stdout}\n{out.stderr}")

    def test_live_by_default(self):
        self.assertEqual(
            self._enable_kwargs(),
            {"trace": None, "trace_policy": None, "trace_granularity": None,
             "trace_resources": None, "mask_inputs": None, "mask_selectors": None, "secrets": None,
             "record_order": None, "mcp": None, "parallel": None, "watch": None},
        )

    def test_devtools_mode_trace_selects_per_test_failure_archives(self):
        self.assertEqual(
            self._enable_kwargs(env={"DEVTOOLS_MODE": "trace"}),
            {"trace": True, "trace_policy": "retain-on-failure",
             "trace_granularity": "test", "trace_resources": None,
             "mask_inputs": None, "mask_selectors": None, "secrets": None,
             "record_order": None, "mcp": None, "parallel": None, "watch": None},
        )

    def test_what_the_command_line_chose_wins(self):
        # The examples-smoke job keeps every archive, one per run.
        self.assertEqual(
            self._enable_kwargs(
                "-o", "devtools_trace_policy=on",
                "-o", "devtools_trace_granularity=session",
                env={"DEVTOOLS_MODE": "trace"},
            ),
            {"trace": True, "trace_policy": "on", "trace_granularity": "session",
             "trace_resources": None, "mask_inputs": None, "mask_selectors": None, "secrets": None,
             "record_order": None, "mcp": None, "parallel": None, "watch": None},
        )

    def test_an_exported_setting_is_left_to_enable(self):
        kwargs = self._enable_kwargs(
            env={"DEVTOOLS_MODE": "trace", "DEVTOOLS_TRACE_POLICY": "on"}
        )
        self.assertEqual(kwargs["trace_policy"], None)
        self.assertEqual(kwargs["trace_granularity"], "test")
        # Both exported: trace mode must still come from DEVTOOLS_MODE itself,
        # since an exported setting does not imply it.
        kwargs = self._enable_kwargs(env={
            "DEVTOOLS_MODE": "trace",
            "DEVTOOLS_TRACE_POLICY": "on",
            "DEVTOOLS_TRACE_GRANULARITY": "session",
        })
        self.assertEqual(
            kwargs,
            {"trace": True, "trace_policy": None, "trace_granularity": None,
             "trace_resources": None, "mask_inputs": None, "mask_selectors": None, "secrets": None,
             "record_order": None, "mcp": None, "parallel": None, "watch": None},
        )


class ResolveMcpTest(unittest.TestCase):
    def test_the_flag_or_the_ini_turns_it_on_and_nothing_leaves_it_to_enable(self):
        self.assertTrue(plugin._resolve_mcp(_Config({"--devtools-mcp": True})))
        self.assertTrue(plugin._resolve_mcp(_Config(ini={"devtools_mcp": True})))
        self.assertFalse(plugin._resolve_mcp(_Config(ini={"devtools_mcp": False})))
        self.assertIsNone(plugin._resolve_mcp(_Config()))


class ResolveParallelTest(unittest.TestCase):
    def test_the_flag_wins_over_the_ini_and_nothing_leaves_it_to_enable(self):
        ini = {"devtools_parallel": "2"}
        self.assertEqual(plugin._resolve_parallel(_Config({"--devtools-parallel": 4}, ini=ini)), 4)
        self.assertEqual(plugin._resolve_parallel(_Config(ini=ini)), "2")
        self.assertIsNone(plugin._resolve_parallel(_Config()))


class ResolveWatchTest(unittest.TestCase):
    def test_the_flag_or_the_ini_turns_it_off_and_nothing_leaves_it_to_enable(self):
        self.assertFalse(plugin._resolve_watch(_Config({"--devtools-no-watch": True}, ini={"devtools_watch": True})))
        self.assertFalse(plugin._resolve_watch(_Config(ini={"devtools_watch": False})))
        self.assertIsNone(plugin._resolve_watch(_Config()))


if __name__ == "__main__":
    unittest.main()
