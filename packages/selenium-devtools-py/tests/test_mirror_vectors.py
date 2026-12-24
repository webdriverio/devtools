"""Runs ``packages/shared/mirror-vectors.json`` against the Python side of every
function this package mirrors from TypeScript. The TypeScript runner is
``packages/selenium-devtools/tests/mirror-vectors.test.ts``; a case added to
the file is checked by both."""

from __future__ import annotations

import json
import os
import re
import shutil
import tempfile
import unittest
from pathlib import Path
from typing import Any, Dict, List
from unittest import mock

from selenium.webdriver.support import expected_conditions as EC

from selenium_devtools import (
    _contract,
    backend,
    bidi,
    capture_calls,
    capture_timing,
    capturer,
    device,
    drain_rounds,
    frames,
    input_masking,
    instrumentation,
    network_replay,
    network_twins,
    order_recording,
    ordered_replay,
    output_dir,
    page_bodies,
    page_resources,
    performance,
    read_value_locators,
    replay_blocked,
    replay_guard,
    run_id,
    secret_redaction,
    wait_tracking,
)


def _vectors_path() -> Path:
    for parent in Path(__file__).resolve().parents:
        candidate = parent / "packages" / "shared" / "mirror-vectors.json"
        if candidate.exists():
            return candidate
    raise RuntimeError("mirror-vectors.json not found; these tests run in the monorepo")


VECTORS = json.loads(_vectors_path().read_text(encoding="utf-8"))
SECTIONS: Dict[str, Any] = VECTORS["sections"]

RUNNERS = {
    "assertionTarget",
    "nativeSession",
    "runId",
    "outputDir",
    "commandRowId",
    "waitPollKeys",
    "nestedWaitIdentity",
    "performancePayload",
    "waitRowNaming",
    "finalFrameStamp",
    "captureTimingSummary",
    "collectorMaskPrelude",
    "resourceUrlKey",
    "captureGate",
    "secretResolution",
    "secretRedaction",
    "typedSecret",
    "popupBidiHang",
    "replayAnswers",
    "replaysPageLoads",
    "replayUrls",
    "baselineResponsesPath",
    "replayBidiParams",
    "replayGuard",
    "replayBlocked",
    "requestDestination",
    "liveMcpHint",
    "networkTwin",
    "networkTwinPairing",
    "redirectTarget",
    "redirectHop",
    "redirectKeepsBody",
    "keepsPageBody",
    "pageBodyText",
    "pageLoadNavigation",
    "networkRowId",
    "failedAfterResponse",
    "drainRounds",
    "orderScripts",
    "orderPlaces",
    "orderedReplayRelease",
}

UUID4 = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")


def _cases(name: str) -> List[Dict[str, Any]]:
    return SECTIONS[name]["cases"]


class TestEverySectionRuns(unittest.TestCase):
    def test_runs_every_section_the_vectors_file_declares(self):
        self.assertEqual(set(SECTIONS), RUNNERS)


class Grouping:
    def assert_same_grouping(self, observed: List[Any], names: List[str]) -> None:
        """Equal names exactly where the observed values are the same."""
        self.assertEqual(len(observed), len(names))  # type: ignore[attr-defined]
        for i in range(len(observed)):
            for j in range(i + 1, len(observed)):
                self.assertEqual(  # type: ignore[attr-defined]
                    observed[i] is observed[j] or observed[i] == observed[j],
                    names[i] == names[j],
                    f"items {i} and {j} ({names[i]}, {names[j]})",
                )


class TestAssertionTarget(unittest.TestCase):
    @staticmethod
    def _value(raw: Any) -> Any:
        if isinstance(raw, dict) and "$repeat" in raw:
            text, count = raw["$repeat"]
            return text * count
        return raw

    def test_cases(self):
        for case in _cases("assertionTarget"):
            with self.subTest(case["name"]):
                read_value_locators.reset()
                for step in case["steps"]:
                    if "remember" in step:
                        read_value_locators.remember(self._value(step["remember"]), step["selector"])
                    elif "rememberMany" in step:
                        many = step["rememberMany"]
                        for i in range(many["count"]):
                            read_value_locators.remember(f"{many['prefix']}{i}", many["selector"])
                    elif "lookup" in step:
                        self.assertEqual(
                            read_value_locators.selector_for(self._value(step["lookup"])),
                            step["expect"],
                            step,
                        )
                    else:
                        operands = [self._value(v) for v in step["resolve"]]
                        self.assertEqual(
                            read_value_locators.assertion_target(*operands), step["expect"], step
                        )
        read_value_locators.reset()


class TestNetworkRowId(unittest.TestCase):
    def test_cases(self):
        for case in _cases("networkRowId"):
            with self.subTest(case["name"]):
                self.assertEqual(
                    frames.network_row_id(case["requestId"], case["redirectCount"]),
                    case["expect"],
                )


class TestFailedAfterResponse(unittest.TestCase):
    def test_cases(self):
        for case in _cases("failedAfterResponse"):
            with self.subTest(case["name"]):
                sent = bidi.request_sent_kwargs({
                    "request": {"request": "S1", "url": "https://x/app.v2.js", "method": "GET"},
                    "timestamp": 1,
                })
                pending = {sent["request_id"]: sent}
                started, finished = {}, {}
                if case["started"]:
                    bidi.keep_started_response(case["started"], started, finished)
                if case.get("completed"):
                    bidi.forget_started_response(case["completed"], started, finished)
                closed = bidi.fetch_error_kwargs(case["failure"], pending, started)
                self.assertEqual(
                    {
                        "status": closed["status"],
                        "statusText": closed["status_text"],
                        "error": closed["error"],
                        "responseHeaders": closed.get("response_headers"),
                    },
                    case["expect"],
                )


class TestDrainRounds(unittest.TestCase):
    def test_cases(self):
        for case in _cases("drainRounds"):
            with self.subTest(case["name"]):
                if "merge" in case:
                    self.assertEqual(drain_rounds.merge_drain_payloads(*case["merge"]), case["expect"])
                    continue
                if "rounds" not in case:
                    self.assertEqual(drain_rounds.held_trace_items(case["held"]), case["expect"])
                    continue
                rounds = case["rounds"]
                replies = list(rounds.get("replies", []))
                repeat = rounds.get("repeatReply")
                calls = []

                def drain():
                    calls.append(1)
                    if repeat is not None:
                        return repeat
                    return replies[len(calls) - 1] if len(calls) <= len(replies) else None

                merged = drain_rounds.drain_held(rounds["first"], drain)
                if repeat is not None:
                    expect = dict(case["expect"])
                    count = expect.pop("mutationCount")
                    self.assertEqual(len(merged["mutations"]), count)
                    for key, value in expect.items():
                        self.assertEqual(merged[key], value)
                    self.assertEqual(len(calls), case["drains"])
                    continue
                self.assertEqual(merged, case["expect"])
                self.assertEqual(len(calls), case["drains"])


class TestPopupBidiHang(unittest.TestCase):
    def test_cases(self):
        for case in _cases("popupBidiHang"):
            with self.subTest(case["name"]):
                caps = case["capabilities"]
                self.assertEqual(
                    {
                        "major": capture_calls.chrome_major_version(caps),
                        "affected": capture_calls.has_popup_bidi_hang(caps),
                        "ceilings": capture_calls.capture_ceilings_apply(caps),
                    },
                    case["expect"],
                )


class TestNativeSession(unittest.TestCase):
    def test_cases(self):
        for case in _cases("nativeSession"):
            with self.subTest(case["name"]):
                caps = case["capabilities"]
                self.assertEqual(
                    {
                        "nativeApp": device.is_native_app_session(caps),
                        "platform": device.native_platform(caps),
                    },
                    case["expect"],
                )


class TestRunId(unittest.TestCase):
    def setUp(self):
        saved = os.environ.get(_contract.ENV_RUN_ID)
        ended = run_id._run_ended

        def restore():
            run_id._run_ended = ended
            if saved is None:
                os.environ.pop(_contract.ENV_RUN_ID, None)
            else:
                os.environ[_contract.ENV_RUN_ID] = saved

        self.addCleanup(restore)

    def test_publishes_to_the_variable_the_vectors_name(self):
        self.assertEqual(_contract.ENV_RUN_ID, SECTIONS["runId"]["envVar"])

    def test_cases(self):
        for case in _cases("runId"):
            with self.subTest(case["name"]):
                run_id._run_ended = False
                if case["env"] is None:
                    os.environ.pop(_contract.ENV_RUN_ID, None)
                else:
                    os.environ[_contract.ENV_RUN_ID] = case["env"]
                resolved = run_id.resolve_run_id()
                if case["expect"] == "inherited":
                    self.assertEqual(resolved, case["env"])
                else:
                    self.assertRegex(resolved, UUID4)
                    self.assertEqual(os.environ.get(_contract.ENV_RUN_ID), resolved)


class TestOutputDir(unittest.TestCase):
    def test_cases(self):
        for case in _cases("outputDir"):
            with self.subTest(case["name"]):
                root = os.path.realpath(tempfile.mkdtemp(prefix="mirror-vectors-"))
                self.addCleanup(self._remove, root)

                def at(rel: str) -> str:
                    return os.path.join(root, *rel.replace("<installed>", "site-packages").split("/"))

                for d in case["dirs"]:
                    os.makedirs(at(d), exist_ok=True)
                for d in case.get("readOnly", []):
                    os.chmod(at(d), 0o555)
                    if os.access(at(d), os.W_OK):
                        self.skipTest("running as a user that ignores directory modes")
                given = case["input"]
                kwargs = {
                    "user_configured_dir": given.get("userConfiguredDir"),
                    "test_file_path": given.get("testFilePath"),
                    "fallback_dir": given.get("fallbackDir"),
                }
                kwargs = {k: (at(v) if v else v) for k, v in kwargs.items()}
                self.assertEqual(output_dir.resolve_adapter_output_dir(**kwargs), at(case["expect"]))

    @staticmethod
    def _remove(root: str) -> None:
        for dirpath, _dirs, _files in os.walk(root):
            os.chmod(dirpath, 0o755)
        shutil.rmtree(root, ignore_errors=True)


class _Transport:
    connected = True

    def send_json(self, scope: str, data: Any) -> bool:
        return True

    def close(self) -> None:
        pass


class _RecordingSink(_Transport):
    def __init__(self) -> None:
        self.sent: List[Any] = []

    def send_json(self, scope: str, data: Any) -> bool:
        self.sent.append((scope, data))
        return True


class TestCommandRowId(unittest.TestCase):
    def test_cases(self):
        section = SECTIONS["commandRowId"]
        for case in section["cases"]:
            with self.subTest(case["name"]):
                bounds: List[int] = []

                def draw(bound: int, value: int = case["draw"]) -> int:
                    bounds.append(bound)
                    return value

                with mock.patch.object(capturer.secrets, "randbelow", draw):
                    session = capturer.SessionCapturer(_Transport())
                self.assertEqual(bounds, [section["randomBound"]])
                ids = [
                    session.capture_command(command="click", args=[], start_time=0, call_source=None)["id"]
                    for _ in case["ids"]
                ]
                self.assertEqual(ids, case["ids"])
                self.assertEqual(case["ids"][0], case["draw"] * section["rowsPerProcess"])
                self.assertLess(case["ids"][-1], 2**53)


class _FakeWait:
    """Stands in for ``WebDriverWait``: evaluates its condition once per poll."""

    polls = 1

    def __init__(self, polls: int = 1) -> None:
        self.polls = polls

    def until(self, method: Any, message: str = "") -> Any:
        for _ in range(self.polls):
            method(None)
        return True

    def until_not(self, method: Any, message: str = "") -> Any:
        return self.until(method, message)


class _WaitTracking(unittest.TestCase):
    def setUp(self):
        wait_tracking.uninstall()
        package_dir = os.path.dirname(wait_tracking.__file__)
        wait_tracking.install(object(), lambda: (package_dir,), _FakeWait)
        self.addCleanup(wait_tracking.uninstall)


class TestWaitPollKeys(_WaitTracking, Grouping):
    @staticmethod
    def _poll(call: Dict[str, Any]) -> Any:
        return wait_tracking.poll_of(call["command"], call["args"], call["selector"])

    def test_cases(self):
        for case in _cases("waitPollKeys"):
            with self.subTest(case["name"]):
                if "outsideWait" in case:
                    for call in case["outsideWait"]:
                        self.assertIsNone(self._poll(call))
                    continue
                polls = case["polls"]
                keys: List[str] = []
                scopes: List[Any] = []
                index = iter(polls)

                def condition(_driver: Any) -> None:
                    for call in next(index):
                        scope, key = self._poll(call)
                        keys.append(key)
                        scopes.append(scope)

                _FakeWait(len(polls)).until(condition)
                self.assertTrue(all(s is scopes[0] for s in scopes))
                self.assert_same_grouping(keys, [n for poll in case["expect"] for n in poll])


class TestNestedWaitIdentity(_WaitTracking, Grouping):
    def test_cases(self):
        observed: List[Any] = []

        def record() -> bool:
            observed.append(wait_tracking.poll_of("probe", [], None)[0])
            return True

        # Anonymous, with different bodies: only their code tells them apart.
        conditions = {
            "A": lambda _d: record() and "A",
            "B": lambda _d: record() and "B",
            "C": lambda _d: record() and "C",
        }

        def start_inner(condition_id: str) -> None:
            _FakeWait().until(conditions[condition_id])

        for case in _cases("nestedWaitIdentity"):
            with self.subTest(case["name"]):
                observed.clear()
                outer_polls = iter(case["outerPolls"])

                def outer(_driver: Any) -> None:
                    for condition_id in next(outer_polls):
                        start_inner(condition_id)

                _FakeWait(len(case["outerPolls"])).until(outer)
                self.assert_same_grouping(list(observed), [n for poll in case["expect"] for n in poll])


def _without_nulls(value: Any) -> Any:
    """null and absent are one state on the wire; see the section's notes."""
    if isinstance(value, dict):
        return {k: _without_nulls(v) for k, v in value.items() if v is not None}
    if isinstance(value, list):
        return [_without_nulls(v) for v in value]
    return value


class TestPerformancePayload(unittest.TestCase):
    def test_cases(self):
        for case in _cases("performancePayload"):
            with self.subTest(case["name"]):
                row: Dict[str, Any] = {"command": "url"}
                applied = performance.apply_performance_data(row, case["payload"], case["navigatedUrl"])
                self.assertEqual({"applied": applied, "row": _without_nulls(row)}, case["expect"])


class TestWaitRowNaming(unittest.TestCase):
    FACTORIES = {
        "elementLocated": EC.presence_of_element_located,
        "elementVisible": EC.visibility_of_element_located,
    }

    def _condition(self, given: Dict[str, Any]) -> Any:
        if given["factory"] == "titleIs":
            return EC.title_is("Home")
        if given["factory"] == "function":
            return lambda _driver: True
        locator = given["locator"]
        return self.FACTORIES[given["factory"]]((locator["using"], locator["value"]))

    def test_cases(self):
        for case in _cases("waitRowNaming"):
            with self.subTest(case["name"]):
                given = case["condition"]
                command, selector = wait_tracking.wait_row_name(
                    self._condition(given), given.get("negated", False)
                )
                self.assertEqual({"command": command, "selector": selector}, case["expect"])


class TestFinalFrameStamp(unittest.TestCase):
    def test_cases(self):
        for case in _cases("finalFrameStamp"):
            with self.subTest(case["name"]):
                rows = [(row["command"], row["timestamp"]) for row in case["commands"]]
                stamp = instrumentation._final_frame_stamp(
                    rows, case["testStartMs"], case["lastCapturedTimestamp"]
                )
                expect = None if case["expect"] is None else (case["expect"]["command"], case["expect"]["timestamp"])
                self.assertEqual(stamp, expect)


class TestCaptureTimingSummary(unittest.TestCase):
    def test_cases(self):
        for case in _cases("captureTimingSummary"):
            with self.subTest(case["name"]):
                summary = capture_timing.summarize(case["records"], case["wall"])
                self.assertEqual(
                    {
                        "summary": summary,
                        "formatted": capture_timing.format_summary(summary, case["file"]),
                    },
                    case["expect"],
                )


def _fresh_mask(options: Dict[str, Any]) -> None:
    """The vectors' camelCase options as keywords, explicit so the environment cannot leak in."""
    input_masking.configure(
        mask_inputs=options.get("maskInputs", True),
        mask_selectors=options.get("maskSelectors", []),
    )


class TestCollectorMaskPrelude(unittest.TestCase):
    def tearDown(self):
        _fresh_mask({})

    def test_cases(self):
        for case in _cases("collectorMaskPrelude"):
            with self.subTest(case["name"]):
                _fresh_mask(case["options"])
                self.assertEqual(input_masking.capture_mask_prelude(), case["expect"])


class TestSecretResolution(unittest.TestCase):
    def test_cases(self):
        for case in _cases("secretResolution"):
            with self.subTest(case["name"]):
                secrets, warnings = secret_redaction.resolve_secrets(case["entries"], case["env"])
                self.assertEqual({"secrets": secrets, "warnings": warnings}, case["expect"])


class TestSecretRedaction(unittest.TestCase):
    def test_cases(self):
        for case in _cases("secretRedaction"):
            with self.subTest(case["name"]):
                redactor = secret_redaction.create_secret_redactor(
                    case["secrets"], auth_headers=case["authHeaders"], typed=case["typed"]
                )
                value = case["value"] if redactor is None else redactor.redact(case["value"])
                self.assertEqual(value, case["expect"])


class TestTypedSecret(unittest.TestCase):
    def test_cases(self):
        for case in _cases("typedSecret"):
            with self.subTest(case["name"]):
                text = secret_redaction.typed_text(case["parts"])
                redacts = secret_redaction.redacts_typed_text(text, case["fieldType"], case.get("answered", True))
                self.assertEqual({"text": text, "redacts": redacts}, case["expect"])


class TestResourceUrlKey(unittest.TestCase):
    def test_cases(self):
        for case in _cases("resourceUrlKey"):
            with self.subTest(case["name"]):
                self.assertEqual(page_resources.url_key(case["url"]), case["expect"])


class TestRequestDestination(unittest.TestCase):
    def test_cases(self):
        for case in _cases("requestDestination"):
            with self.subTest(case["name"]):
                self.assertEqual(bidi.request_destination(case["request"], case.get("navigation")), case["expect"])


class TestReplaysPageLoads(unittest.TestCase):
    def test_cases(self):
        for case in _cases("replaysPageLoads"):
            with self.subTest(case["name"]):
                self.assertEqual(network_replay.replays_page_loads(case["capabilities"]), case["expect"])


class TestReplayUrls(unittest.TestCase):
    def test_cases(self):
        for case in _cases("replayUrls"):
            with self.subTest(case["name"]):
                self.assertEqual(network_replay.ReplayResponder(case["responses"], case.get("requests")).urls(case["pageLoads"]), case["expect"])


class TestReplayAnswers(unittest.TestCase):
    def test_cases(self):
        for case in _cases("replayAnswers"):
            with self.subTest(case["name"]):
                responder = network_replay.ReplayResponder(case["responses"], case.get("requests"))
                served = []
                for step in case["steps"]:
                    if step[0] == "start":
                        responder.start_test()
                    else:
                        load = step[0] == "load"
                        match = responder.match("GET", step[1], True) if load else responder.match(step[1], step[2])
                        if match["kind"] == "unrecorded":
                            served.append("blocked")
                        elif match.get("unanswered"):
                            served.append("open")
                        elif match.get("failed"):
                            served.append("failed")
                        else:
                            served.append((match.get("response") or {}).get("body"))
                self.assertEqual(served, case["expect"])
                if "counts" in case:
                    self.assertEqual(responder.take_counts(), case["counts"])


class TestReplayBidiParams(unittest.TestCase):
    def test_cases(self):
        for case in _cases("replayBidiParams"):
            with self.subTest(case["name"]):
                if case["fn"] == "addInterceptParams":
                    got = network_replay.add_intercept_params(case["input"])
                elif case["fn"] == "interceptParams":
                    responder = network_replay.ReplayResponder(case["input"]["responses"], case["input"].get("requests"))
                    got = network_replay.intercept_params(responder, case["input"]["urls"], case["input"]["pageLoads"])
                elif case["fn"] == "addInterceptParamsByPath":
                    whole = case["input"]["whole"]
                    got = network_replay.add_intercept_params(case["input"]["urls"], lambda url: url in whole)
                elif case["fn"] == "provideResponseParams":
                    got = network_replay.provide_response_params(case["input"]["request"], case["input"]["response"])
                else:
                    got = network_replay.blocked_request_of(case["input"])
                self.assertEqual(got, case["expect"])


class TestReplayBlocked(unittest.TestCase):
    def test_cases(self):
        for case in _cases("replayBlocked"):
            with self.subTest(case["name"]):
                blocked = replay_blocked.BlockedRequests()
                taken = []
                for step in case["steps"]:
                    if step[0] == "note":
                        blocked.note(step[1])
                    else:
                        taken.append(blocked.take())
                self.assertEqual(taken, case["expect"])
                self.assertEqual(blocked.all(), case["all"])


class TestReplayGuard(unittest.TestCase):
    def test_cases(self):
        for case in _cases("replayGuard"):
            with self.subTest(case["name"]):
                if case["fn"] == "replayPathKey":
                    got = replay_guard.replay_path_key(*case["input"])
                elif case["fn"] == "replayGuardOf":
                    got = replay_guard.replay_guard_of(case["input"])
                else:
                    got = replay_guard.replay_guard_preload(case["input"])
                self.assertEqual(got, case["expect"])


class TestBaselineResponsesPath(unittest.TestCase):
    def test_cases(self):
        for case in _cases("baselineResponsesPath"):
            with self.subTest(case["name"]):
                self.assertEqual(network_replay.responses_path(case["testUid"]), case["expect"])
class TestNetworkTwin(unittest.TestCase):
    def test_cases(self):
        for case in _cases("networkTwin"):
            with self.subTest(case["name"]):
                self.assertEqual(network_twins.is_network_twin(case["page"], case["driver"]), case["expect"])


class TestNetworkTwinPairing(unittest.TestCase):
    def test_cases(self):
        for case in _cases("networkTwinPairing"):
            with self.subTest(case["name"]):
                stats: Dict[str, Any] = {"pending": {}}
                for d in case["drivers"]:
                    network_twins.remember_finalized(
                        stats,
                        {
                            "request_id": d["id"],
                            "url": d["url"],
                            "method": d["method"],
                            "timestamp": d["wallTime"],
                            "start_time": d["wallTime"],
                            "wall_time": d["wallTime"],
                            "request_type": "fetch",
                            "end_time": d.get("endTime"),
                            "status": d.get("status"),
                            "response_headers": d.get("responseHeaders"),
                        },
                    )
                transport = _RecordingSink()
                network_twins.fold_page_bodies(stats, capturer.SessionCapturer(transport), case["pages"])
                folds = [
                    [row["id"], row.get("requestBody"), row.get("responseBody")]
                    for _, rows in transport.sent
                    for row in rows
                ]
                self.assertEqual(folds, case["expect"])


class TestRedirectHop(unittest.TestCase):
    def test_cases(self):
        for case in _cases("redirectHop"):
            with self.subTest(case["name"]):
                self.assertEqual(network_twins.is_redirect_hop(case["from"], case["next"]), case["expect"])


class TestKeepsPageBody(unittest.TestCase):
    def test_cases(self):
        for case in _cases("keepsPageBody"):
            with self.subTest(case["name"]):
                self.assertEqual(page_bodies.keeps_page_body(case["navigation"], case["row"]), case["expect"])


class TestPageLoadNavigation(unittest.TestCase):
    def test_cases(self):
        for case in _cases("pageLoadNavigation"):
            with self.subTest(case["name"]):
                navigation = case["navigation"]
                if isinstance(navigation, dict):
                    navigation = type("Wrapper", (), navigation)()
                self.assertEqual(page_bodies.navigation_id_of(navigation), case["expect"])


class TestPageBodyText(unittest.TestCase):
    def test_cases(self):
        for case in _cases("pageBodyText"):
            with self.subTest(case["name"]):
                self.assertEqual(page_bodies.bytes_text(case["bytes"]), case["expect"])


class TestRedirectKeepsBody(unittest.TestCase):
    def test_cases(self):
        for case in _cases("redirectKeepsBody"):
            with self.subTest(case["name"]):
                self.assertEqual(network_twins.redirect_keeps_body(case["row"]), case["expect"])


class TestRedirectTarget(unittest.TestCase):
    def test_cases(self):
        for case in _cases("redirectTarget"):
            with self.subTest(case["name"]):
                self.assertEqual(network_twins.redirect_target(case["row"]), case["expect"])


class TestCaptureGate(unittest.TestCase):
    def test_cases(self):
        for case in _cases("captureGate"):
            with self.subTest(case["name"]):
                params = {"script": case["script"], "args": []} if "script" in case else {}
                command = instrumentation._capture_command(case["command"], params)
                self.assertEqual(
                    {
                        "command": command,
                        "capture": instrumentation._capture_due(
                            command, case["awaitingInitialFrame"]
                        ),
                    },
                    case["expect"],
                )



class TestOrderScripts(unittest.TestCase):
    def test_cases(self):
        fns = {
            "orderRecordingPrelude": order_recording.order_recording_prelude,
            "orderReplayPreload": ordered_replay.order_replay_preload,
        }
        for case in _cases("orderScripts"):
            with self.subTest(case["name"]):
                if case["fn"] == "withOrderRecording":
                    order_recording.configure(case["recording"])
                    try:
                        self.assertEqual(order_recording.with_order_recording(case["input"]), case["expect"])
                    finally:
                        order_recording.configure(False)
                    continue
                self.assertEqual(fns[case["fn"]](), case["expect"])


class TestOrderPlaces(unittest.TestCase):
    def test_cases(self):
        for case in _cases("orderPlaces"):
            with self.subTest(case["name"]):
                if case["fn"] == "isPageSeq":
                    got = order_recording.is_page_seq(case["input"])
                elif case["fn"] == "isOrderReplayResult":
                    got = ordered_replay.is_order_replay_result(case["input"])
                else:
                    got = ordered_replay.replays_in_order(case["input"]["orderEvents"], case["input"]["commands"])
                self.assertEqual(got, case["expect"])


class TestOrderedReplayRelease(unittest.TestCase):
    def test_cases(self):
        for case in _cases("orderedReplayRelease"):
            with self.subTest(case["name"]):
                seen: List[str] = []
                # A timer the page does not hold yet: its first `fire` reports it unseen.
                not_yet_held = set(case.get("notYetHeld", []))

                class Page:
                    def step(self, step):
                        if step["step"] == "expect":
                            return {"seen": False, "settled": True, "doc": step["event"]["doc"]}
                        unseen = step["step"] == "fire" and step["event"]["seq"] in not_yet_held
                        not_yet_held.discard(step["event"]["seq"])
                        seen.append(f"{step['step']} {step['event']['seq']}{' not held yet' if unseen else ''}")
                        return {"seen": not unseen, "settled": True, "doc": step["event"]["doc"]}

                    def add_preload_script(self, _declaration):
                        return "preload"

                    def remove_preload_script(self, _script_id):
                        return None

                ordered = ordered_replay.OrderedReplay(case["order"])
                ordered.arm_page(Page())
                if case.get("refusedPage"):
                    refusing = mock.Mock()
                    refusing.add_preload_script.side_effect = RuntimeError("no BiDi")
                    refusing.step.side_effect = lambda step: seen.append(f"refused {step['step']}")
                    ordered.arm_page(refusing)
                for method, url in case["held"]:
                    ordered.hold(
                        ordered_replay.HeldRequest(
                            method,
                            url,
                            lambda url=url: seen.append(f"answer {url}"),
                            lambda url=url: seen.append(f"fail {url}"),
                        )
                    )
                released = []
                for call in case["calls"]:
                    if call[0] == "command":
                        ordered.before_command(
                            call[1], (lambda: seen.append("placed")) if case.get("placed") else None
                        )
                    else:
                        ordered.while_waiting()
                    released.append(seen[:])
                    seen.clear()
                self.assertEqual(released, case["expect"])
                if "report" in case:
                    self.assertEqual(ordered.take_report(), case["report"])


class TestLiveMcpHint(unittest.TestCase):
    def test_cases(self):
        for case in _cases("liveMcpHint"):
            with self.subTest(case["name"]):
                self.assertEqual(backend.live_mcp_hint(case["url"]), case["expect"])


if __name__ == "__main__":
    unittest.main()
