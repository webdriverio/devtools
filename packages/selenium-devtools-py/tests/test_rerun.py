"""The commands the dashboard's run controls spawn.

Every case here is a string the BACKEND will hand to a shell in a fresh
process, so the assertions are about the exact command text — there is no
runtime on our side to correct a template that came out wrong.
"""

import os
import sys
import unittest
from types import SimpleNamespace
from unittest import mock

from selenium_devtools import rerun
from selenium_devtools._contract import (
    ENV_LAUNCH_COMMAND,
    ENV_PARALLEL_COMMAND,
    ENV_REUSE,
    ENV_RUNNER_CWD,
    ENV_SHARE,
    RERUN_SLOT_TEST_ID,
)

PY = rerun._quote([sys.executable])
ROOT = "/repo"
# A path that really exists — `configure_script` refuses anything that is not a
# file, so a made-up path would make those cases pass for the wrong reason.
SCRIPT = os.path.abspath(__file__)


class RerunTestCase(unittest.TestCase):
    def setUp(self) -> None:
        # `_reset_for_tests`, not `reset`: ownership of ENV_RUNNER_CWD outlives
        # a reset by design, so each case has to start as a fresh process would.
        rerun._reset_for_tests()
        # Both are inherited, and both decide what this module publishes — so a
        # suite run FROM the dashboard's own rerun (which exports them) would
        # otherwise assert against that rerun's environment rather than a fresh
        # process's.
        self._saved = {
            key: os.environ.pop(key, None)
            for key in (
                ENV_RUNNER_CWD,
                ENV_REUSE,
                ENV_LAUNCH_COMMAND,
                ENV_PARALLEL_COMMAND,
                ENV_SHARE,
            )
        }
        self.addCleanup(self._restore)

    def _restore(self) -> None:
        rerun._reset_for_tests()
        for key, value in self._saved.items():
            os.environ.pop(key, None)
            if value is not None:
                os.environ[key] = value

    def configure_pytest(self, args, positionals=(), rootdir=ROOT):
        rerun.configure_pytest(
            args=list(args), positionals=list(positionals), rootdir=rootdir
        )
        return rerun.run_options()


class TestRunAllInParallel(RerunTestCase):
    def _command(self, args=(), workers=False):
        rerun.configure_pytest(args=list(args), positionals=[], rootdir=ROOT, workers=workers)
        options = rerun.run_options()
        return options.get("parallelCommand"), options["launchCommand"]

    def test_it_is_the_launch_command_or_the_workers_of_xdist(self):
        parallel, launch = self._command(["-k", "login"])
        self.assertEqual(parallel, launch)
        parallel, launch = self._command(["-n", "4"], workers=True)
        self.assertEqual(parallel, f"{launch} -n {{{{parallel}}}}")

    def test_the_last_failed_tests_are_not_shared_out(self):
        self.assertIsNone(self._command(["--lf"])[0])

    def test_a_rerun_passes_on_the_one_it_was_started_with(self):
        with mock.patch.dict(os.environ, {ENV_REUSE: "1", ENV_PARALLEL_COMMAND: "pytest -n {{parallel}}"}):
            self.assertEqual(self._command(["a.py::test_one"])[0], "pytest -n {{parallel}}")

    def test_each_process_takes_whole_classes_whatever_their_order(self):
        def item(suite, name):
            return SimpleNamespace(parent=SimpleNamespace(nodeid=suite), nodeid=f"{suite}::{name}")

        items = [
            item(suite, name)
            for suite in ("a.py", "a.py::TestOne", "b.py::TestTwo")
            for name in ("test_x", "test_y[1::2]")
        ]
        taken = []
        for share, order in (("1/2", items), ("2/2", items[::-1])):
            with mock.patch.dict(os.environ, {ENV_SHARE: share}):
                taken.append({i.nodeid for i in rerun.keep_share(order)})
        self.assertFalse(taken[0] & taken[1])
        self.assertEqual(taken[0] | taken[1], {i.nodeid for i in items})
        self.assertEqual({n.split("::test_")[0] for n in taken[1]}, {"a.py::TestOne"})
        self.assertIs(rerun.keep_share(items), items)


class TestHowManySuitesRunAtOnce(RerunTestCase):
    def _published(self, parallel=None, env=None):
        with mock.patch.dict(os.environ, {"DEVTOOLS_PARALLEL": env} if env else {}):
            rerun.configure_parallel(parallel)
        return rerun.run_options().get("parallel")

    def test_the_option_wins_over_the_environment(self):
        self.assertEqual(self._published(2, env="5"), 2)

    def test_the_environment_or_an_ini_value_is_text(self):
        self.assertEqual(self._published(env="5"), 5)
        self.assertEqual(self._published("4"), 4)

    def test_nothing_is_published_without_one_or_for_nonsense(self):
        self.assertIsNone(self._published())
        with self.assertLogs(rerun._log, level="WARNING"):
            self.assertIsNone(self._published(0))
        with self.assertLogs(rerun._log, level="WARNING"):
            self.assertIsNone(self._published(env="many"))


class TestWhetherASaveReruns(RerunTestCase):
    def _published(self, watch=None, env=None):
        with mock.patch.dict(os.environ, {"DEVTOOLS_WATCH": env} if env else {}):
            rerun.configure_watch(watch)
        return rerun.run_options()["watch"]

    def test_it_does_unless_the_option_or_the_environment_says_no(self):
        self.assertTrue(self._published())
        self.assertFalse(self._published(env="off"))
        self.assertFalse(self._published(False))
        self.assertTrue(self._published(True, env="0"))


class TestALiteralSecretStaysOutOfBothCommands(RerunTestCase):
    """A ``--devtools-secret`` value would reach the dashboard redacted and rerun as the placeholder."""

    def test_both_spellings_are_dropped_and_a_secret_env_is_kept(self):
        options = self.configure_pytest(
            [
                "--devtools-secret", "SuperSecretPassword!",
                "--devtools-secret=hunter22",
                "--devtools-secret-env", "LOGIN_PASSWORD",
                "-p", "no:cacheprovider",
            ]
        )
        for command in (options["launchCommand"], options["rerunCommand"]):
            self.assertNotIn("SuperSecretPassword!", command)
            self.assertNotIn("hunter22", command)
            self.assertNotIn("--devtools-secret ", command)
            self.assertIn("--devtools-secret-env LOGIN_PASSWORD", command)
            self.assertIn("-p no:cacheprovider", command)


class TestARerunChildsRunAll(RerunTestCase):
    """Run-all is inherited from the spawner, never derived from a rerun
    child's own invocation — see REUSE_ENV.LAUNCH_COMMAND in shared."""

    def test_the_handed_down_command_wins_over_this_invocation(self):
        os.environ[ENV_REUSE] = "1"
        os.environ[ENV_LAUNCH_COMMAND] = f"{PY} -m pytest"
        # What the backend spawns for a targeted rerun: the template with one
        # nodeid substituted in, which pytest reports back as a positional.
        options = self.configure_pytest(
            ["tests/test_a.py::test_two"], ["tests/test_a.py::test_two"]
        )

        self.assertEqual(options["launchCommand"], f"{PY} -m pytest")
        self.assertNotIn("test_two", str(options["launchCommand"]))

    def test_the_rerun_template_is_still_this_processs_own(self):
        # Only Run-all is inherited. The template has to describe how THIS
        # interpreter selects a test, which the parent's command cannot say.
        os.environ[ENV_REUSE] = "1"
        os.environ[ENV_LAUNCH_COMMAND] = "python -m pytest"
        options = self.configure_pytest(["-p", "no:cacheprovider"])

        self.assertEqual(
            options["rerunCommand"],
            f"{PY} -m pytest -p no:cacheprovider {RERUN_SLOT_TEST_ID}",
        )

    def test_a_first_run_still_derives_its_own(self):
        # No handshake: this is the original run, and its invocation IS the
        # right answer — including a narrowing the user asked for.
        options = self.configure_pytest(["tests/unit"], ["tests/unit"])

        self.assertEqual(
            options["launchCommand"],
            f"{PY} -m pytest {os.path.abspath('tests/unit')}",
        )

    def test_a_leftover_variable_without_a_handshake_is_ignored(self):
        # Inherited like any other variable, so a stale export from an earlier
        # rerun would otherwise scope Run-all on a run that is nobody's child.
        os.environ[ENV_LAUNCH_COMMAND] = f"{PY} -m pytest one_test.py::only"
        options = self.configure_pytest(["tests/unit"], ["tests/unit"])

        self.assertEqual(
            options["launchCommand"],
            f"{PY} -m pytest {os.path.abspath('tests/unit')}",
        )

    def test_an_empty_handshake_is_not_a_command(self):
        os.environ[ENV_REUSE] = "1"
        os.environ[ENV_LAUNCH_COMMAND] = ""
        options = self.configure_pytest(["tests/unit"], ["tests/unit"])

        self.assertEqual(
            options["launchCommand"],
            f"{PY} -m pytest {os.path.abspath('tests/unit')}",
        )


class TestPytestCommands(RerunTestCase):
    def test_the_rerun_template_ends_in_the_slot_the_backend_fills(self):
        options = self.configure_pytest(["tests/test_a.py"], ["tests/test_a.py"])

        # Bare, not quoted: the backend shell-quotes the id it substitutes, and
        # a pre-quoted slot would nest the quotes and select nothing.
        self.assertEqual(
            options["rerunCommand"], f"{PY} -m pytest {RERUN_SLOT_TEST_ID}"
        )

    def test_the_launch_command_keeps_the_whole_selection(self):
        options = self.configure_pytest(["tests/"], ["tests/"])

        self.assertEqual(
            options["launchCommand"],
            f"{PY} -m pytest {os.path.abspath('tests/')}",
        )

    def test_the_interpreter_is_this_one_not_whatever_python_resolves_to(self):
        # The rerun must run under the venv that has selenium and this adapter
        # installed. `python3` off the backend's PATH need not be that one.
        options = self.configure_pytest(["tests/"], ["tests/"])

        self.assertTrue(options["launchCommand"].startswith(PY))
        self.assertTrue(str(options["rerunCommand"]).startswith(PY))

    def test_a_nodeid_positional_is_dropped_so_reruns_do_not_stack(self):
        # The state a rerun's own child process is in: its argv carries the
        # nodeid the previous rerun selected. Left in place, pytest would union
        # it with the next one and each rerun would run one test more.
        options = self.configure_pytest(
            ["tests/test_a.py::TestLogin::test_valid"],
            ["tests/test_a.py::TestLogin::test_valid"],
        )

        self.assertEqual(
            options["rerunCommand"], f"{PY} -m pytest {RERUN_SLOT_TEST_ID}"
        )

    def test_options_that_do_not_select_tests_survive(self):
        options = self.configure_pytest(
            ["-p", "no:cacheprovider", "-x", "--maxfail=2", "tests/"], ["tests/"]
        )

        self.assertEqual(
            options["rerunCommand"],
            f"{PY} -m pytest -p no:cacheprovider -x --maxfail=2 "
            f"{RERUN_SLOT_TEST_ID}",
        )

    def test_an_options_value_is_never_mistaken_for_a_positional(self):
        # `no:cacheprovider` is not a path, and pytest does not report it as a
        # positional — dropping it while keeping `-p` would make `-p` swallow
        # the id appended after it.
        options = self.configure_pytest(["-p", "no:cacheprovider"], [])

        self.assertIn("-p no:cacheprovider", str(options["rerunCommand"]))


class TestSelectorsAreStripped(RerunTestCase):
    """A targeted rerun names its entry, so anything else that narrows the run
    can only narrow it further — usually to nothing, which pytest reports as a
    clean exit."""

    def assert_stripped(self, args):
        options = self.configure_pytest([*args, "tests/"], ["tests/"])
        self.assertEqual(
            options["rerunCommand"],
            f"{PY} -m pytest {RERUN_SLOT_TEST_ID}",
            f"{args} survived into the rerun template",
        )
        # …but the launch command re-runs what the user asked for.
        self.assertIn(args[0], str(options["launchCommand"]))

    def test_keyword_and_marker_filters(self):
        for args in (["-k", "login"], ["-m", "smoke"], ["-kloGin"], ["-msmoke"]):
            with self.subTest(args=args):
                self.assert_stripped(args)

    def test_deselect_in_both_forms(self):
        for args in (
            ["--deselect", "tests/test_a.py::test_x"],
            ["--deselect=tests/test_a.py::test_x"],
        ):
            with self.subTest(args=args):
                self.assert_stripped(args)

    def test_last_failed_and_stepwise_flags(self):
        for flag in ("--lf", "--last-failed", "--ff", "--sw", "--stepwise", "--nf"):
            with self.subTest(flag=flag):
                self.assert_stripped([flag])

    def test_xdist_parallelism(self):
        # A one-entry rerun has nothing to parallelise, and each worker would
        # connect to the dashboard as its own run.
        for args in (["-n", "4"], ["-nauto"], ["--numprocesses=4"], ["--dist", "load"]):
            with self.subTest(args=args):
                self.assert_stripped(args)


class TestCapabilitiesMatchWhatCanBeServiced(RerunTestCase):
    def test_pytest_can_service_every_control(self):
        options = self.configure_pytest(["tests/"], ["tests/"])

        self.assertEqual(
            options["runCapabilities"],
            {"canRunSuites": True, "canRunTests": True, "canRunAll": True},
        )

    def test_a_plain_script_can_rerun_its_one_entry(self):
        # A script's tree is one synthetic suite holding one synthetic test, and
        # both denote the whole run — so relaunching the script IS running that
        # row, and refusing those controls would disable the button beside the
        # only row there is.
        rerun.configure_script([SCRIPT])
        options = rerun.run_options()

        self.assertEqual(
            options["runCapabilities"],
            {"canRunSuites": True, "canRunTests": True, "canRunAll": True},
        )
        self.assertEqual(
            options["launchCommand"], f"{PY} {rerun._quote([SCRIPT])}"
        )

    def test_a_script_rerun_carries_no_slot_to_substitute(self):
        # There is nothing to select, so the template is the launch command
        # itself and the backend substitutes nothing into it.
        rerun.configure_script([SCRIPT])
        options = rerun.run_options()

        self.assertEqual(options["rerunCommand"], options["launchCommand"])
        self.assertNotIn(RERUN_SLOT_TEST_ID, str(options["rerunCommand"]))

    def test_a_script_that_is_not_a_file_publishes_nothing(self):
        # `python -c '...'` reports the flag itself as argv[0], and an
        # interactive session reports nothing. Either would advertise a Run-all
        # that reruns a path that does not exist.
        for argv in (["-c"], [""], []):
            with self.subTest(argv=argv):
                rerun.reset()
                rerun.configure_script(argv)

                self.assertNotIn("launchCommand", rerun.run_options())
                self.assertFalse(
                    any(rerun.run_options()["runCapabilities"].values())
                )

    def test_nothing_configured_refuses_everything(self):
        # The default has to be all-off: with no bag at all the app falls back
        # to all-true and the buttons render enabled.
        self.assertEqual(
            rerun.run_options(),
            {
                "runCapabilities": {
                    "canRunSuites": False,
                    "canRunTests": False,
                    "canRunAll": False,
                }
            },
        )

    def test_a_script_launch_never_overwrites_a_framework_one(self):
        # `enable()` calls configure_script unconditionally, and for a pytest
        # run the plugin has already published the better commands. The script
        # argv here is a real file, so only the already-published check can be
        # what stops it.
        self.configure_pytest(["tests/"], ["tests/"])
        rerun.configure_script([SCRIPT])

        self.assertIn("rerunCommand", rerun.run_options())
        self.assertTrue(rerun.run_options()["runCapabilities"]["canRunTests"])

    def test_reset_refuses_everything_again(self):
        self.configure_pytest(["tests/"], ["tests/"])
        rerun.reset()

        self.assertNotIn("launchCommand", rerun.run_options())


class TestTheDirectoryTheRerunSpawnsIn(RerunTestCase):
    def test_pytest_spawns_in_rootdir_because_nodeids_are_relative_to_it(self):
        self.configure_pytest(["tests/"], ["tests/"], rootdir=ROOT)

        self.assertEqual(os.environ[ENV_RUNNER_CWD], ROOT)

    def test_a_script_spawns_where_it_was_launched(self):
        rerun.configure_script([SCRIPT])

        self.assertEqual(os.environ[ENV_RUNNER_CWD], os.getcwd())

    def test_an_explicit_setting_is_left_alone(self):
        os.environ[ENV_RUNNER_CWD] = "/somewhere/else"

        self.configure_pytest(["tests/"], ["tests/"])

        self.assertEqual(os.environ[ENV_RUNNER_CWD], "/somewhere/else")

    def test_a_second_run_in_one_process_restamps_the_directory(self):
        # disable() + enable() again, for a project somewhere else. Keeping the
        # first run's directory would spawn its reruns in the wrong project,
        # where every nodeid names a path that does not exist.
        self.configure_pytest(["tests/"], ["tests/"], rootdir="/repo-a")
        rerun.reset()  # what disable() does
        self.configure_pytest(["tests/"], ["tests/"], rootdir="/repo-b")

        self.assertEqual(os.environ[ENV_RUNNER_CWD], "/repo-b")

    def test_an_explicit_setting_survives_a_second_run_too(self):
        # The replacement above must not turn into ownership of a value someone
        # else set: an explicit DEVTOOLS_RUNNER_CWD is an instruction.
        os.environ[ENV_RUNNER_CWD] = "/somewhere/else"

        self.configure_pytest(["tests/"], ["tests/"], rootdir="/repo-a")
        rerun.reset()
        self.configure_pytest(["tests/"], ["tests/"], rootdir="/repo-b")

        self.assertEqual(os.environ[ENV_RUNNER_CWD], "/somewhere/else")

    def test_an_override_between_two_runs_is_respected(self):
        # Exported AFTER a run this adapter stamped, which is the case a plain
        # "we wrote it once" flag gets wrong: the value in the environment is no
        # longer the one we wrote, so it is the caller's and not our leftover.
        self.configure_pytest(["tests/"], ["tests/"], rootdir="/repo-a")
        rerun.reset()
        os.environ[ENV_RUNNER_CWD] = "/chosen/by/the/caller"

        self.configure_pytest(["tests/"], ["tests/"], rootdir="/repo-b")

        self.assertEqual(os.environ[ENV_RUNNER_CWD], "/chosen/by/the/caller")

    def test_an_override_equal_to_our_own_stamp_is_indistinguishable(self):
        # Accepted limitation, pinned here so it reads as a decision rather
        # than an oversight. The environment is the only channel, and a caller
        # who exports the SAME path the adapter already stamped leaves it
        # byte-identical to our leftover — no comparison can separate the two,
        # so the second run treats it as ours. Pinning a directory across runs
        # is done by exporting it BEFORE the first `enable()`, which is never
        # claimed as ours (the two tests above).
        self.configure_pytest(["tests/"], ["tests/"], rootdir="/repo-a")
        rerun.reset()
        os.environ[ENV_RUNNER_CWD] = "/repo-a"

        self.configure_pytest(["tests/"], ["tests/"], rootdir="/repo-b")

        self.assertEqual(os.environ[ENV_RUNNER_CWD], "/repo-b")

    def test_unsetting_it_between_two_runs_stamps_again(self):
        # The other side of the same comparison: nobody set it, so there is no
        # instruction to respect and the second run needs its own directory.
        self.configure_pytest(["tests/"], ["tests/"], rootdir="/repo-a")
        rerun.reset()
        del os.environ[ENV_RUNNER_CWD]

        self.configure_pytest(["tests/"], ["tests/"], rootdir="/repo-b")

        self.assertEqual(os.environ[ENV_RUNNER_CWD], "/repo-b")


class TestQuoting(RerunTestCase):
    def test_a_path_with_a_space_survives_the_shell(self):
        options = self.configure_pytest(
            ["my tests/test_a.py"], ["my tests/test_a.py"]
        )

        self.assertIn(
            rerun._quote([os.path.abspath("my tests/test_a.py")]),
            str(options["launchCommand"]),
        )


if __name__ == "__main__":
    unittest.main()
