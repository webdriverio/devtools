import sys
import threading
import types
import unittest
from unittest import mock

from selenium_devtools import bidi, frames, network_twins, page_bodies
from selenium_devtools.capturer import SessionCapturer

from wire_contract import RecordingTransport


class FakeLogEntry:
    """Mimics selenium's ConsoleLogEntry/JavaScriptLogEntry dataclass."""

    def __init__(self, level, text, method=None, args=None, stacktrace=None):
        self.level = level
        self.text = text
        if method is not None:
            self.method = method
        if args is not None:
            self.args = args
        if stacktrace is not None:
            self.stacktrace = stacktrace


def _string(value):
    return {"type": "string", "value": value}


def _number(value):
    return {"type": "number", "value": value}


class TestConsoleMapping(unittest.TestCase):
    def test_normalize_level_maps_and_falls_back(self):
        self.assertEqual(bidi.normalize_level("SEVERE"), "error")
        self.assertEqual(bidi.normalize_level("warning"), "warn")
        self.assertEqual(bidi.normalize_level("info"), "info")
        self.assertEqual(bidi.normalize_level("mystery"), "log")
        self.assertEqual(bidi.normalize_level(None), "log")

    def test_console_kwargs_from_object_text_fallback(self):
        # No args on the entry -> falls back to .text as a single-element list.
        level, args = bidi.console_kwargs(FakeLogEntry("error", "boom"))
        self.assertEqual(level, "error")
        self.assertEqual(args, ["boom"])

    def test_console_kwargs_from_dict_message_fallback(self):
        level, args = bidi.console_kwargs({"level": "warning", "message": "hi"})
        self.assertEqual(level, "warn")
        self.assertEqual(args, ["hi"])

    def test_console_kwargs_captures_all_args(self):
        # console.log('a', {b:1}, 42) -> args come through as RemoteValues.
        entry = {
            "level": "info",
            "method": "log",
            "text": "a [object Object] 42",  # BiDi's flattened text
            "args": [
                _string("a"),
                {"type": "object", "value": [[_string("b"), _number(1)]]},
                _number(42),
            ],
        }
        level, args = bidi.console_kwargs(entry)
        self.assertEqual(level, "log")
        self.assertEqual(args, ["a", {"b": 1}, 42])

    def test_console_kwargs_prefers_method_over_level(self):
        # BiDi 'level' is coarse (only debug/info/warn/error); 'method' is exact.
        entry = {"level": "info", "method": "debug", "args": [_string("d")]}
        level, args = bidi.console_kwargs(entry)
        self.assertEqual(level, "debug")
        self.assertEqual(args, ["d"])

    def test_console_kwargs_each_level(self):
        cases = {
            "log": "log",
            "info": "info",
            "warn": "warn",
            "warning": "warn",
            "error": "error",
            "debug": "debug",
            "trace": "trace",
        }
        for method, expected in cases.items():
            entry = {"method": method, "args": [_string("x")]}
            level, args = bidi.console_kwargs(entry)
            self.assertEqual(level, expected, f"method={method}")
            self.assertEqual(args, ["x"])

    def test_console_kwargs_empty_args_not_replaced_by_text(self):
        # A real console.log() with no arguments -> empty list, no text fallback.
        entry = {"method": "log", "text": "should-not-appear", "args": []}
        level, args = bidi.console_kwargs(entry)
        self.assertEqual(level, "log")
        self.assertEqual(args, [])


class TestRemoteValueDeserialization(unittest.TestCase):
    def test_primitives(self):
        self.assertEqual(bidi.remote_value_to_py(_string("hi")), "hi")
        self.assertEqual(bidi.remote_value_to_py(_number(7)), 7)
        self.assertEqual(
            bidi.remote_value_to_py({"type": "boolean", "value": True}), True
        )
        self.assertIsNone(bidi.remote_value_to_py({"type": "null"}))
        self.assertIsNone(bidi.remote_value_to_py({"type": "undefined"}))

    def test_bigint_parsed(self):
        self.assertEqual(
            bidi.remote_value_to_py({"type": "bigint", "value": "12345678901234567890"}),
            12345678901234567890,
        )

    def test_array_and_object_nested(self):
        arr = {"type": "array", "value": [_string("a"), _number(1)]}
        self.assertEqual(bidi.remote_value_to_py(arr), ["a", 1])
        obj = {
            "type": "object",
            "value": [[_string("k"), {"type": "array", "value": [_number(2)]}]],
        }
        self.assertEqual(bidi.remote_value_to_py(obj), {"k": [2]})

    def test_non_remote_value_passthrough(self):
        self.assertEqual(bidi.remote_value_to_py("plain"), "plain")
        self.assertEqual(bidi.remote_value_to_py(42), 42)
        self.assertEqual(bidi.remote_value_to_py({"no": "type"}), {"no": "type"})


class TestJsErrorMapping(unittest.TestCase):
    def test_js_error_is_error_level_with_message(self):
        level, args = bidi.js_error_kwargs({"level": "error", "text": "boom"})
        self.assertEqual(level, "error")
        self.assertEqual(args, ["boom"])

    def test_js_error_includes_stacktrace(self):
        entry = {
            "text": "ReferenceError: x is not defined",
            "stacktrace": {
                "callFrames": [
                    {
                        "functionName": "doThing",
                        "url": "https://x/app.js",
                        "lineNumber": 12,
                        "columnNumber": 5,
                    }
                ]
            },
        }
        level, args = bidi.js_error_kwargs(entry)
        self.assertEqual(level, "error")
        self.assertEqual(len(args), 1)
        self.assertIn("ReferenceError: x is not defined", args[0])
        self.assertIn("at doThing (https://x/app.js:12:5)", args[0])

    def test_js_error_object_entry(self):
        level, args = bidi.js_error_kwargs(FakeLogEntry("error", "kaboom"))
        self.assertEqual(level, "error")
        self.assertEqual(args, ["kaboom"])

    def test_js_error_no_stack_is_message_only(self):
        level, args = bidi.js_error_kwargs({"text": "oops", "stacktrace": None})
        self.assertEqual(args, ["oops"])


class TestNetworkMapping(unittest.TestCase):
    def test_request_sent_kwargs_shape(self):
        params = {
            "request": {
                "request": "req-1",
                "url": "https://x/app.js",
                "method": "GET",
                "headers": [{"name": "Accept", "value": {"value": "*/*"}}],
            },
            "timestamp": 1000,
        }
        kw = bidi.request_sent_kwargs(params)
        self.assertEqual(kw["request_id"], "req-1")
        self.assertEqual(kw["url"], "https://x/app.js")
        self.assertEqual(kw["method"], "GET")
        self.assertEqual(kw["status"], None)
        self.assertEqual(kw["start_time"], 1000)
        self.assertEqual(kw["request_type"], "script")  # .js extension
        self.assertEqual(kw["request_headers"], {"accept": "*/*"})

    def test_request_sent_kwargs_keep_the_destination(self):
        def sent(destination):
            request = {"request": "req-1", "url": "https://x/a", "method": "GET"}
            if destination is not None:
                request["destination"] = destination
            return bidi.request_sent_kwargs({"request": request, "timestamp": 1})

        self.assertEqual(sent("")["destination"], "")
        self.assertEqual(frames.network_request(**sent("script"))["destination"], "script")
        self.assertNotIn("destination", sent(None))
        self.assertNotIn("destination", sent(7))

    def test_request_sent_kwargs_none_without_id(self):
        self.assertIsNone(bidi.request_sent_kwargs({"request": {}}))

    def test_response_completed_merges_over_pending(self):
        pending = {}
        req = bidi.request_sent_kwargs(
            {"request": {"request": "req-2", "url": "https://x/api",
                         "method": "POST"}, "timestamp": 1000}
        )
        pending[req["request_id"]] = req
        resp = bidi.response_completed_kwargs(
            {
                "request": {
                    "request": "req-2",
                    "timings": {"requestTime": 0, "responseEnd": 250},
                },
                "response": {"status": 201, "statusText": "Created",
                             "mimeType": "application/json", "bytesReceived": 42},
                "timestamp": 1300,
            },
            pending,
        )
        self.assertEqual(resp["status"], 201)
        self.assertEqual(resp["status_text"], "Created")
        self.assertEqual(resp["size"], 42)
        self.assertEqual(resp["request_type"], "fetch")  # json mime
        self.assertEqual(resp["time"], 250)  # from timings, not timestamp delta
        self.assertEqual(resp["end_time"], 1000 + 250)

    def test_fetch_error_closes_the_pending_request_as_failed(self):
        pending = {}
        req = bidi.request_sent_kwargs(
            {"request": {"request": "req-4", "url": "https://x/beacon",
                         "method": "POST"}, "timestamp": 1000}
        )
        pending[req["request_id"]] = req
        failed = bidi.fetch_error_kwargs(
            {"request": {"request": "req-4"}, "timestamp": 1250,
             "errorText": "net::ERR_BLOCKED_BY_CLIENT"},
            pending,
        )
        self.assertEqual(failed["status"], 0)
        self.assertEqual(failed["error"], "net::ERR_BLOCKED_BY_CLIENT")
        self.assertEqual(failed["status_text"], "net::ERR_BLOCKED_BY_CLIENT")
        self.assertEqual(failed["time"], 250)
        self.assertEqual(failed["url"], "https://x/beacon")

    def test_fetch_error_keeps_a_started_response_404(self):
        pending = {}
        req = bidi.request_sent_kwargs(
            {"request": {"request": "S1", "url": "https://x/app.v2.js",
                         "method": "GET"}, "timestamp": 1000}
        )
        pending[req["request_id"]] = req
        # Chrome 158 sends responseStarted 404, then fetchError, for a 404 script.
        started = {"S1": bidi.response_started_entry({
            "request": {"request": "S1"},
            "response": {
                "status": 404, "statusText": "Not Found", "mimeType": "text/plain",
                "headers": [{"name": "Content-Type",
                             "value": {"type": "string", "value": "text/plain"}}],
            },
        })}
        failed = bidi.fetch_error_kwargs(
            {"request": {"request": "S1"}, "timestamp": 1010,
             "errorText": "net::ERR_ABORTED"},
            pending, started,
        )
        self.assertEqual(failed["status"], 404)
        self.assertEqual(failed["status_text"], "Not Found")
        self.assertEqual(failed["error"], "net::ERR_ABORTED")
        self.assertEqual(failed["response_headers"], {"content-type": "text/plain"})
        self.assertEqual(started, {})

    def test_a_completed_response_frees_only_its_own_hop(self):
        started = {"S1": {"status": 200}, "R1": {"status": 200}, "R1#1": {"status": 302}}
        finished = {}
        bidi.forget_started_response({"request": {"request": "R1"}}, started, finished)
        bidi.forget_started_response({"response": {"status": 200}}, started, finished)
        self.assertEqual(sorted(started), ["R1#1", "S1"])
        self.assertEqual(finished, {})

    def test_a_started_answer_handled_after_its_completion_is_not_kept(self):
        started, finished = {}, {}
        done = {"request": {"request": "R1"}, "response": {"status": 200}}
        bidi.forget_started_response(done, started, finished)
        bidi.keep_started_response(done, started, finished)
        self.assertEqual((started, finished), ({}, {}))
        bidi.keep_started_response(done, started, finished)
        self.assertEqual(sorted(started), ["R1"])

    def test_hops_remembered_as_finished_are_capped(self):
        started, finished = {}, {}
        for i in range(300):
            bidi.forget_started_response({"request": {"request": f"R{i}"}}, started, finished)
        self.assertEqual(len(finished), 256)
        self.assertNotIn("R0", finished)

    def test_a_started_response_without_a_status_is_not_kept(self):
        self.assertIsNone(
            bidi.response_started_entry({"request": {"request": "S1"}, "response": {}})
        )

    def test_fetch_error_none_when_unmatched(self):
        self.assertIsNone(
            bidi.fetch_error_kwargs({"request": {"request": "ghost"}}, {})
        )

    def test_response_completed_none_when_unmatched(self):
        self.assertIsNone(
            bidi.response_completed_kwargs({"request": {"request": "ghost"}}, {})
        )

    def test_response_timing_falls_back_to_timestamp_delta(self):
        pending = {}
        req = bidi.request_sent_kwargs(
            {"request": {"request": "req-3", "url": "https://x"},
             "timestamp": 500}
        )
        pending[req["request_id"]] = req
        resp = bidi.response_completed_kwargs(
            {"request": {"request": "req-3"}, "response": {"status": 200},
             "timestamp": 700},
            pending,
        )
        self.assertEqual(resp["end_time"], 700)
        self.assertEqual(resp["time"], 200)

    def test_headers_to_object_handles_non_list(self):
        self.assertIsNone(bidi.headers_to_object(None))
        self.assertIsNone(bidi.headers_to_object("nope"))


class TestRequestType(unittest.TestCase):
    def test_mime_type_precedence(self):
        self.assertEqual(bidi.request_type_for("https://x/", "text/html"), "document")
        self.assertEqual(bidi.request_type_for("https://x/a", "text/css"), "stylesheet")
        self.assertEqual(bidi.request_type_for("https://x/a.js"), "script")
        self.assertEqual(bidi.request_type_for("https://x/pic.png"), "image")
        self.assertEqual(bidi.request_type_for("https://x/unknown"), "xhr")


class TestAttachDefensive(unittest.TestCase):
    """attach must degrade — never raise — when BiDi isn't available."""

    def _capturer(self):
        return SessionCapturer(RecordingTransport())

    def test_attach_skips_without_websocket_capability(self):
        class Driver:
            caps = {"browserName": "chrome"}  # no webSocketUrl
        self.assertFalse(bidi.attach(Driver(), self._capturer()))

    def test_attach_skips_a_capability_that_is_not_a_socket_address(self):
        # safaridriver echoes the requested `True` back instead of a ws:// URL;
        # selenium's connection thread crashes on it, so it is not BiDi.
        class Driver:
            caps = {"browserName": "Safari", "webSocketUrl": True}

            @property
            def script(self):
                raise AssertionError("must not be touched")

        self.assertFalse(bidi.attach(Driver(), self._capturer()))

    def test_attach_survives_channel_errors(self):
        class Driver:
            caps = {"webSocketUrl": "ws://x"}

            @property
            def script(self):
                raise RuntimeError("no bidi here")

            @property
            def network(self):
                raise RuntimeError("no bidi here")

        # Both channels raise; attach returns False without propagating.
        self.assertFalse(bidi.attach(Driver(), self._capturer()))

    def test_a_failed_network_attach_is_recorded_as_not_attached(self):
        # The drain reads this to decide whether the page's own network
        # entries are the session's capture or a duplicate of BiDi's.
        class Driver:
            caps = {"webSocketUrl": "ws://x"}

            @property
            def script(self):
                raise RuntimeError("no bidi here")

            @property
            def network(self):
                raise RuntimeError("no bidi here")

        stats = {}
        bidi.attach(Driver(), self._capturer(), stats)
        self.assertFalse(bidi.network_serving(stats))

    def test_network_serving_needs_a_subscription_that_delivered(self):
        # Appium's BiDi shim accepts the subscription and then sends nothing,
        # so "attached" alone would withhold the only network capture there is.
        self.assertFalse(bidi.network_serving(None))
        self.assertFalse(bidi.network_serving({}))
        self.assertFalse(bidi.network_serving({"attached": False}))
        self.assertFalse(bidi.network_serving({"attached": True}))
        self.assertFalse(bidi.network_serving({"attached": False, "observed": True}))
        self.assertTrue(bidi.network_serving({"attached": True, "observed": True}))

    def test_console_handler_pushes_to_capturer(self):
        """End-to-end: a fake script channel drives capture_console."""
        cap = self._capturer()

        class Script:
            def add_console_message_handler(self, cb):
                cb(FakeLogEntry("info", "hello"))

            def add_javascript_error_handler(self, cb):
                pass

        class Driver:
            caps = {"webSocketUrl": "ws://x"}
            script = Script()

            @property
            def network(self):
                raise RuntimeError("skip network")

        self.assertTrue(bidi.attach(Driver(), cap))
        console = [d for s, d in cap._tx.sent if s == "consoleLogs"]
        self.assertEqual(len(console), 1)
        self.assertEqual(console[0][0]["type"], "info")
        self.assertEqual(console[0][0]["args"], ["hello"])
        self.assertEqual(console[0][0]["source"], "browser")

    def test_console_and_js_error_routed_separately(self):
        """console entries -> console_kwargs; JS errors -> js_error_kwargs."""
        cap = self._capturer()

        class Script:
            def add_console_message_handler(self, cb):
                cb({
                    "method": "warn",
                    "args": [{"type": "string", "value": "danger"},
                             {"type": "number", "value": 9}],
                })

            def add_javascript_error_handler(self, cb):
                cb({
                    "level": "error",
                    "text": "TypeError: boom",
                    "stacktrace": {"callFrames": [
                        {"functionName": "f", "url": "u", "lineNumber": 1,
                         "columnNumber": 2}
                    ]},
                })

        class Driver:
            caps = {"webSocketUrl": "ws://x"}
            script = Script()

            @property
            def network(self):
                raise RuntimeError("skip network")

        self.assertTrue(bidi.attach(Driver(), cap))
        console = [d[0] for s, d in cap._tx.sent if s == "consoleLogs"]
        self.assertEqual(len(console), 2)
        self.assertEqual(console[0]["type"], "warn")
        self.assertEqual(console[0]["args"], ["danger", 9])
        self.assertEqual(console[1]["type"], "error")
        self.assertIn("TypeError: boom", console[1]["args"][0])
        self.assertIn("at f (u:1:2)", console[1]["args"][0])

    def test_malformed_console_entry_is_no_op_not_raise(self):
        """A handler that trips on a bad entry must not propagate the error."""
        cap = self._capturer()

        class Script:
            def add_console_message_handler(self, cb):
                cb(object())  # no level/method/args/text attrs

            def add_javascript_error_handler(self, cb):
                pass

        class Driver:
            caps = {"webSocketUrl": "ws://x"}
            script = Script()

            @property
            def network(self):
                raise RuntimeError("skip network")

        # Must not raise; a plain object degrades to a log-level empty-text entry.
        self.assertTrue(bidi.attach(Driver(), cap))


def fake_network_module(with_event_manager=True):
    """A stand-in for selenium 4.44+'s regenerated `bidi.network`.

    Faked rather than skipped-without-selenium: the installed selenium here is
    4.36, so the 4.44+ path has no other way to be exercised, and it is the path
    every new user is on.
    """
    module = types.ModuleType("selenium.webdriver.common.bidi.network")

    class EventConfig:
        def __init__(self, event_key, bidi_event, event_class):
            self.event_key = event_key
            self.bidi_event = bidi_event
            self.event_class = event_class

    class TypedWrapper:
        """selenium's own deserializer: builds the generated dataclass, which
        for these events keeps only its one declared field."""

        def __init__(self, bidi_event, event_class):
            self.event_class = bidi_event
            self._python_class = event_class

        def from_json(self, params):
            if self._python_class is dict:
                return params
            declared = getattr(self._python_class, "DECLARED", ())
            return self._python_class(
                **{k: v for k, v in params.items() if k in declared}
            )

    class BeforeRequestSentParameters:
        DECLARED = ("initiator",)

        def __init__(self, initiator=None):
            self.initiator = initiator

    class Conn:
        """The websocket connection. `add_callback` CLOSES OVER the deserializer
        it is handed, which is what lets the adapter pass its own in rather than
        publish it to a shared map."""

        def __init__(self):
            self.callbacks = {}  # event name -> [(callback_id, fn)]
            self.next_id = 0

        def add_callback(self, event, callback):
            self.next_id += 1
            self.callbacks.setdefault(event.event_class, []).append(
                (self.next_id, lambda params: callback(event.from_json(params)))
            )
            return self.next_id

        def remove_callback(self, event, callback_id):
            entries = self.callbacks.get(event.event_class, [])
            self.callbacks[event.event_class] = [
                entry for entry in entries if entry[0] != callback_id
            ]

    class EventManager:
        def __init__(self, configs):
            self.conn = Conn()
            self.subscribed = []
            self.tracked = []
            # One deserializer per BiDi event, shared by every subscriber.
            self._event_wrappers = {
                config.bidi_event: TypedWrapper(config.bidi_event, config.event_class)
                for config in configs.values()
            }

        def subscribe_to_event(self, bidi_event, contexts=None):
            self.subscribed.append(bidi_event)

        def add_callback_to_tracking(self, bidi_event, callback_id):
            self.tracked.append((bidi_event, callback_id))

        def remove_callback_from_tracking(self, bidi_event, callback_id):
            self.tracked.remove((bidi_event, callback_id))

        def unsubscribe_from_event(self, bidi_event):
            # Selenium only unsubscribes when no callbacks remain, so a live
            # consumer's subscription cannot be taken down by someone else's
            # unwind. Mirrored, or the test would pass on a wrong implementation.
            if any(event == bidi_event for event, _ in self.tracked):
                return
            while bidi_event in self.subscribed:
                self.subscribed.remove(bidi_event)

    class Network:
        EVENT_CONFIGS = {
            "before_request_sent": EventConfig(
                "before_request_sent",
                "network.beforeRequestSent",
                BeforeRequestSentParameters,
            ),
            "response_completed": EventConfig(
                "response_completed", "network.responseCompleted", dict
            ),
        }

        def __init__(self):
            self._event_manager = EventManager(self.EVENT_CONFIGS)

        def add_event_handler(self, event, callback, contexts=None):
            """Selenium's own registration, which the adapter does NOT use: it
            takes the deserializer from the shared map. Kept so a test can
            register through it and prove it still gets selenium's own."""
            config = self.EVENT_CONFIGS.get(event)
            if config is None:
                raise ValueError(f"Event '{event}' not found")
            wrapper = self._event_manager._event_wrappers[config.bidi_event]
            return self._event_manager.conn.add_callback(wrapper, callback)

    if not with_event_manager:
        del Network.add_event_handler
        Network.EVENT_CONFIGS = None

    module.EventConfig = EventConfig
    module.Network = Network
    module.BeforeRequestSentParameters = BeforeRequestSentParameters
    return module


class NewSeleniumDriver:
    """A 4.44+ driver. Records WHEN `.network` is first touched, because the
    deserializers are built in `Network.__init__` — registering after that is
    too late, and the failure would be silent."""

    def __init__(self, network, log):
        self.caps = {"webSocketUrl": "ws://x"}
        self._network = network
        self._log = log

    @property
    def network(self):
        self._log.append("network accessed")
        return self._network

    @property
    def script(self):
        raise RuntimeError("console not under test")


class TestTheEventManagerPath(unittest.TestCase):
    """selenium 4.44+ — registering against the regenerated BiDi layer."""

    @staticmethod
    def _dispatch(network, bidi_event, params):
        """Deliver an event the way selenium's connection does."""
        for _callback_id, fn in network._event_manager.conn.callbacks[bidi_event]:
            fn(params)

    def test_raw_params_reach_the_handlers_and_are_captured(self):
        module = fake_network_module()
        network = module.Network()
        capturer = SessionCapturer(RecordingTransport())

        with mock.patch.dict(
            sys.modules, {"selenium.webdriver.common.bidi.network": module}
        ):
            self.assertTrue(
                bidi._attach_network(NewSeleniumDriver(network, []), capturer)
            )

        self._dispatch(network, "network.beforeRequestSent", {
            "request": {"request": "R1", "url": "https://x/a.js", "method": "GET"},
            "timestamp": 1000,
        })
        self._dispatch(network, "network.responseCompleted", {
            "request": {"request": "R1"}, "timestamp": 1200,
            "response": {"status": 200, "statusText": "OK",
                         "mimeType": "text/javascript", "bytesReceived": 12},
        })

        # capture_network sends one batch per call, each a list of one frame.
        frames = [
            batch[0] for scope, batch in capturer._tx.sent
            if scope == "networkRequests"
        ]
        self.assertEqual(len(frames), 2)
        self.assertEqual(frames[0]["url"], "https://x/a.js")
        self.assertEqual(frames[1]["status"], 200)  # correlated with the request

    def _attached_capturer(self, transport=None, stats=None):
        module = fake_network_module()
        network = module.Network()
        capturer = SessionCapturer(transport or RecordingTransport())
        with mock.patch.dict(
            sys.modules, {"selenium.webdriver.common.bidi.network": module}
        ):
            self.assertTrue(
                bidi._attach_network(NewSeleniumDriver(network, []), capturer, stats)
            )
        return network, capturer

    def test_a_completion_racing_its_request_is_sent_after_it(self):
        """selenium runs each event callback on its own thread; a completed
        frame that overtook its pending frame was replaced by it on the
        dashboard, leaving a served request pending for the session."""
        transport = RecordingTransport()
        in_send = threading.Event()
        release = threading.Event()
        real_send = transport.send_json

        def send_json(scope, data):
            if scope == "networkRequests" and data[0].get("status") is None:
                in_send.set()
                release.wait(5)
            return real_send(scope, data)

        transport.send_json = send_json
        network, _ = self._attached_capturer(transport)
        request = threading.Thread(target=self._dispatch, args=(
            network, "network.beforeRequestSent", {
                "request": {"request": "R1", "url": "https://x/a.js", "method": "GET"},
                "timestamp": 1000,
            }))
        response = threading.Thread(target=self._dispatch, args=(
            network, "network.responseCompleted", {
                "request": {"request": "R1"}, "timestamp": 1200,
                "response": {"status": 200, "headers": []},
            }))
        request.start()
        self.assertTrue(in_send.wait(5))
        response.start()
        # Unserialized, the completion is sent in this window, ahead of its request.
        response.join(0.2)
        release.set()
        request.join(5)
        response.join(5)

        statuses = [b[0].get("status") for s, b in transport.sent if s == "networkRequests"]
        self.assertEqual(statuses, [None, 200])

    def test_a_completion_delivered_before_its_request_is_held_for_it(self):
        network, capturer = self._attached_capturer()
        self._dispatch(network, "network.responseCompleted", {
            "request": {"request": "R1"}, "timestamp": 1200,
            "response": {"status": 200},
        })
        self.assertEqual(capturer._tx.sent, [])
        self._dispatch(network, "network.beforeRequestSent", {
            "request": {"request": "R1", "url": "https://x/a.js", "method": "GET"},
            "timestamp": 1000,
        })

        frames = [b[0] for s, b in capturer._tx.sent if s == "networkRequests"]
        self.assertEqual([f.get("status") for f in frames], [None, 200])
        self.assertEqual(frames[1]["url"], "https://x/a.js")

    def test_a_fetch_error_delivered_before_its_request_is_held_for_it(self):
        network, capturer = self._attached_capturer()
        self._dispatch(network, "network.fetchError", {
            "request": {"request": "R1"}, "timestamp": 1100,
            "errorText": "net::ERR_BLOCKED_BY_CLIENT",
        })
        self.assertEqual(capturer._tx.sent, [])
        self._dispatch(network, "network.beforeRequestSent", {
            "request": {"request": "R1", "url": "https://x/beacon", "method": "POST"},
            "timestamp": 1000,
        })

        frames = [b[0] for s, b in capturer._tx.sent if s == "networkRequests"]
        self.assertEqual([f.get("status") for f in frames], [None, 0])
        self.assertEqual(frames[1]["error"], "net::ERR_BLOCKED_BY_CLIENT")

    def test_a_404_script_the_browser_stopped_loading_reads_as_404(self):
        network, capturer = self._attached_capturer()
        self._dispatch(network, "network.responseStarted", {
            "request": {"request": "S1"}, "timestamp": 1010,
            "response": {"status": 404, "statusText": "Not Found", "headers": []},
        })
        self._dispatch(network, "network.beforeRequestSent", {
            "request": {"request": "S1", "url": "https://x/app.v2.js", "method": "GET"},
            "timestamp": 1000,
        })
        self._dispatch(network, "network.fetchError", {
            "request": {"request": "S1"}, "timestamp": 1020,
            "errorText": "net::ERR_ABORTED",
        })

        frames = [b[0] for s, b in capturer._tx.sent if s == "networkRequests"]
        self.assertEqual([f.get("status") for f in frames], [None, 404])
        self.assertEqual(frames[1]["error"], "net::ERR_ABORTED")

    def test_an_open_call_takes_its_started_status_so_a_stream_that_never_completes_reads_as_answered(self):
        network, capturer = self._attached_capturer()
        for request, url, destination in (("C1", "https://x/stream", ""), ("S1", "https://x/app.js", "script")):
            self._dispatch(network, "network.beforeRequestSent", {
                "request": {"request": request, "url": url, "method": "GET", "destination": destination},
                "timestamp": 1000,
            })
            self._dispatch(network, "network.responseStarted", {
                "request": {"request": request}, "timestamp": 1010,
                "response": {"status": 200, "statusText": "OK", "headers": []},
            })

        # Selenium runs each callback on its own thread, so a responseStarted can be handled before its request.
        self._dispatch(network, "network.responseStarted", {
            "request": {"request": "E1"}, "timestamp": 1010,
            "response": {"status": 200, "statusText": "OK", "headers": []},
        })
        self._dispatch(network, "network.beforeRequestSent", {
            "request": {"request": "E1", "url": "https://x/events", "method": "GET", "destination": ""},
            "timestamp": 1000,
        })

        frames = [b[0] for s, b in capturer._tx.sent if s == "networkRequests"]
        self.assertEqual(
            [(f["url"], f.get("status")) for f in frames],
            [("https://x/stream", None), ("https://x/stream", 200), ("https://x/app.js", None), ("https://x/events", 200)],
        )

    def test_a_slow_download_keeps_its_answer_while_other_responses_finish(self):
        network, capturer = self._attached_capturer()
        self._dispatch(network, "network.beforeRequestSent", {
            "request": {"request": "S1", "url": "https://x/big.zip", "method": "GET"},
            "timestamp": 1000,
        })
        self._dispatch(network, "network.responseStarted", {
            "request": {"request": "S1"}, "timestamp": 1010,
            "response": {"status": 200, "statusText": "OK", "headers": []},
        })
        for i in range(600):
            self._dispatch(network, "network.beforeRequestSent", {
                "request": {"request": f"R{i}", "url": f"https://x/{i}.png", "method": "GET"},
                "timestamp": 1020,
            })
            done = {"request": {"request": f"R{i}"}, "timestamp": 1030,
                    "response": {"status": 200, "headers": []}}
            # Selenium runs each callback on its own thread, so either can be handled first.
            first, second = (
                ("network.responseStarted", "network.responseCompleted") if i % 2
                else ("network.responseCompleted", "network.responseStarted")
            )
            self._dispatch(network, first, done)
            self._dispatch(network, second, done)
        self._dispatch(network, "network.fetchError", {
            "request": {"request": "S1"}, "timestamp": 2000,
            "errorText": "net::ERR_ABORTED",
        })

        closed = [b[0] for s, b in capturer._tx.sent
                  if s == "networkRequests" and b[0].get("url") == "https://x/big.zip"]
        self.assertEqual([f.get("status") for f in closed], [None, 200])
        self.assertEqual(closed[1]["error"], "net::ERR_ABORTED")

    def test_a_held_completion_closes_only_its_own_redirect_hop(self):
        network, capturer = self._attached_capturer()
        self._dispatch(network, "network.responseCompleted", {
            "request": {"request": "R1"}, "redirectCount": 0, "timestamp": 1100,
            "response": {"status": 302},
        })
        self._dispatch(network, "network.beforeRequestSent", {
            "request": {"request": "R1", "url": "https://x/next", "method": "GET"},
            "redirectCount": 1, "timestamp": 1200,
        })

        frames = [b[0] for s, b in capturer._tx.sent if s == "networkRequests"]
        self.assertEqual([f.get("status") for f in frames], [None])

    def _form_submit(self, network, hop_request_first=False):
        """A login POST answered 303, then the page it names, under one request id."""
        post_sent = ("network.beforeRequestSent", {
            "request": {"request": "R1", "url": "https://x/authenticate", "method": "POST"},
            "redirectCount": 0, "timestamp": 1000,
        })
        post_answered = ("network.responseCompleted", {
            "request": {"request": "R1"}, "redirectCount": 0, "timestamp": 1100,
            "response": {"status": 303},
        })
        get_sent = ("network.beforeRequestSent", {
            "request": {"request": "R1", "url": "https://x/secure", "method": "GET"},
            "redirectCount": 1, "timestamp": 1150,
        })
        get_answered = ("network.responseCompleted", {
            "request": {"request": "R1"}, "redirectCount": 1, "timestamp": 1300,
            "response": {"status": 200, "mimeType": "text/html"},
        })
        order = [post_sent, get_sent, post_answered, get_answered] if hop_request_first \
            else [post_sent, post_answered, get_sent, get_answered]
        for event, params in order:
            self._dispatch(network, event, params)

    def test_a_form_post_and_its_redirect_target_are_rows_of_their_own(self):
        network, capturer = self._attached_capturer()
        self._form_submit(network)

        frames = [b[0] for s, b in capturer._tx.sent if s == "networkRequests"]
        closed = [f for f in frames if f.get("status") is not None]
        self.assertEqual(
            [(f["id"], f["method"], f["url"], f["status"]) for f in closed],
            [("R1", "POST", "https://x/authenticate", 303), ("R1#1", "GET", "https://x/secure", 200)],
        )
        self.assertEqual(closed[1]["startTime"], 1150)

    def test_the_next_hops_request_handled_first_still_closes_each_hop(self):
        # selenium runs every callback on a thread of its own, so the browser's order can arrive shuffled.
        network, capturer = self._attached_capturer()
        self._form_submit(network, hop_request_first=True)

        frames = [b[0] for s, b in capturer._tx.sent if s == "networkRequests"]
        closed = {f["id"]: f["status"] for f in frames if f.get("status") is not None}
        self.assertEqual(closed, {"R1": 303, "R1#1": 200})

    def test_a_page_load_is_sent_again_with_its_html_whichever_event_arrives_first(self):
        """selenium runs each callback on its own thread, so a response can be handled before its request."""
        sent = ("network.beforeRequestSent", {
            "request": {"request": "R1", "url": "https://x/login", "method": "GET"},
            "navigation": "nav-1", "timestamp": 1000,
        })
        answered = ("network.responseCompleted", {
            "request": {"request": "R1"}, "navigation": "nav-1", "timestamp": 1100,
            "response": {"status": 200, "headers": [
                {"name": "Content-Type", "value": {"type": "string", "value": "text/html"}},
            ]},
        })
        for request_first in (True, False):
            with self.subTest(request_first=request_first):
                stats = {}
                network, capturer = self._attached_capturer(stats=stats)
                stats["page_bodies"] = {"network": network, "collector": "c1", "warned": False}
                with mock.patch.object(page_bodies, "_body_of", return_value="<h1>Login</h1>") as read:
                    for event, params in ([sent, answered] if request_first else [answered, sent]):
                        self._dispatch(network, event, params)
                frames = [b[0] for s, b in capturer._tx.sent if s == "networkRequests"]
                self.assertEqual(frames[-1].get("responseBody"), "<h1>Login</h1>")
                read.assert_called_once_with(stats["page_bodies"], "R1")

    def _redirected_fetch(self, fold_at, hop_request_first=False):
        """A page fetch POSTed and answered 303, then the page it names, with the page's row drained at ``fold_at``."""
        stats = {}
        network, capturer = self._attached_capturer(stats=stats)
        events = [
            ("network.beforeRequestSent", {
                "request": {"request": "R1", "url": "https://x/form", "method": "POST"},
                "redirectCount": 0, "timestamp": 1000,
            }),
            ("network.responseCompleted", {
                "request": {"request": "R1"}, "redirectCount": 0, "timestamp": 1100,
                "response": {"status": 303, "headers": [
                    {"name": "Location", "value": {"type": "string", "value": "/done"}},
                ]},
            }),
            ("network.beforeRequestSent", {
                "request": {"request": "R1", "url": "https://x/done", "method": "GET"},
                "redirectCount": 1, "timestamp": 1150,
            }),
            ("network.responseCompleted", {
                "request": {"request": "R1"}, "redirectCount": 1, "timestamp": 1300,
                "response": {"status": 200},
            }),
        ]
        if hop_request_first:
            events[1], events[2] = events[2], events[1]
        page_row = {
            "id": "p1", "url": "/form", "method": "POST", "type": "fetch", "status": 200,
            "timestamp": 1000, "startTime": 5, "requestBody": "name=a", "responseBody": "landed",
        }
        for at, (event, params) in enumerate(events):
            if at == fold_at:
                network_twins.fold_page_bodies(stats, capturer, [page_row])
            self._dispatch(network, event, params)
        if fold_at == len(events):
            network_twins.fold_page_bodies(stats, capturer, [page_row])
        rows = {}
        for scope, batch in capturer._tx.sent:
            if scope == "networkRequests":
                rows[batch[0]["id"]] = (batch[0].get("requestBody"), batch[0].get("responseBody"))
        return rows

    def test_a_redirected_fetch_gives_each_body_to_its_own_hop_whenever_the_page_row_is_drained(self):
        """The page records one row for the call; its request body is the POST's and its response body the page it landed on."""
        expected = {"R1": ("name=a", None), "R1#1": (None, "landed")}
        for fold_at in (1, 2, 3, 4):
            for hop_request_first in (False, True):
                with self.subTest(fold_at=fold_at, hop_request_first=hop_request_first):
                    self.assertEqual(self._redirected_fetch(fold_at, hop_request_first), expected)

    def test_a_response_whose_request_never_arrives_is_reported_and_capped(self):
        module = fake_network_module()
        network = module.Network()
        capturer = SessionCapturer(RecordingTransport())
        stats = {}
        with mock.patch.dict(
            sys.modules, {"selenium.webdriver.common.bidi.network": module}
        ):
            bidi._attach_network(NewSeleniumDriver(network, []), capturer, stats)

        with mock.patch.object(bidi, "BIDI_EARLY_EVENT_LIMIT", 2):
            for request_id in ("R1", "R2", "R3"):
                self._dispatch(network, "network.responseCompleted", {
                    "request": {"request": request_id}, "timestamp": 1100,
                    "response": {"status": 200},
                })

        self.assertEqual(capturer._tx.sent, [])
        self.assertEqual(sorted(stats["early"]), ["R2", "R3"])
        self.assertEqual(stats["early_dropped"], 1)

        # The evicted response's request arrives after all: a pending row, and the loss is named as a drop.
        self._dispatch(network, "network.beforeRequestSent", {
            "request": {"request": "R1", "url": "https://x/late", "method": "GET"},
            "timestamp": 1000,
        })
        self.assertEqual(
            bidi.network_summary(stats),
            "network: 0 request(s) captured, 1 still awaiting a response at teardown, "
            "2 response(s) whose request was never seen, "
            "1 early response(s) dropped past the hold limit",
        )

    def test_a_request_replay_holds_is_answered_even_once_capture_is_abandoned(self):
        module = fake_network_module()
        network = module.Network()
        capturer = SessionCapturer(RecordingTransport())
        stats = {}
        cancelled = threading.Event()
        with mock.patch.dict(
            sys.modules, {"selenium.webdriver.common.bidi.network": module}
        ):
            bidi._attach_network(NewSeleniumDriver(network, []), capturer, stats, cancelled)
        cancelled.set()
        held = {
            "request": {"request": "R1", "url": "https://x/api", "method": "GET"},
            "isBlocked": True, "intercepts": ["i1"], "timestamp": 1000,
        }
        with mock.patch.object(bidi.network_replay, "handle_request_sent") as answer:
            self._dispatch(network, "network.beforeRequestSent", held)
        answer.assert_called_once_with(stats, held)
        self.assertEqual(capturer._tx.sent, [])

    def test_a_hop_the_replay_answered_closes_marked_replayed_whichever_event_is_handled_first(self):
        """Each event runs on its own thread, so a response can be handled before its request."""
        module = fake_network_module()
        network = module.Network()
        capturer = SessionCapturer(RecordingTransport())
        stats = {}
        with mock.patch.dict(
            sys.modules, {"selenium.webdriver.common.bidi.network": module}
        ):
            bidi._attach_network(NewSeleniumDriver(network, []), capturer, stats)
        stats["replay"] = {"answered": {"SERVED", "EARLY", "HOP#1"}}

        def request(request_id, redirect_count=0):
            self._dispatch(network, "network.beforeRequestSent", {
                "request": {"request": request_id, "url": "https://x/api", "method": "GET"},
                "redirectCount": redirect_count, "timestamp": 1000,
            })

        def completed(request_id, redirect_count=0):
            self._dispatch(network, "network.responseCompleted", {
                "request": {"request": request_id}, "redirectCount": redirect_count,
                "timestamp": 1100, "response": {"status": 200},
            })

        request("SERVED")
        completed("SERVED")
        request("LIVE")
        completed("LIVE")
        completed("EARLY")
        request("EARLY")
        request("HOP", 1)
        completed("HOP", 1)

        closed = [
            batch[0] for scope, batch in capturer._tx.sent
            if scope == "networkRequests" and batch[0].get("status") == 200
        ]
        self.assertEqual(
            [(row["id"], row.get("replayed", False)) for row in closed],
            [("SERVED", True), ("LIVE", False), ("EARLY", True), ("HOP#1", True)],
        )

    def test_a_request_the_browser_gave_up_on_is_closed_as_failed(self):
        """A blocked beacon never completes; without fetchError it sat in the
        Network tab as pending for the rest of the session."""
        module = fake_network_module()
        network = module.Network()
        capturer = SessionCapturer(RecordingTransport())
        stats = {}

        with mock.patch.dict(
            sys.modules, {"selenium.webdriver.common.bidi.network": module}
        ):
            bidi._attach_network(NewSeleniumDriver(network, []), capturer, stats)

        self._dispatch(network, "network.beforeRequestSent", {
            "request": {"request": "R9", "url": "https://x/beacon", "method": "POST"},
            "timestamp": 1000,
        })
        self._dispatch(network, "network.fetchError", {
            "request": {"request": "R9"}, "timestamp": 1100,
            "errorText": "net::ERR_BLOCKED_BY_CLIENT",
        })

        frames = [
            batch[0] for scope, batch in capturer._tx.sent
            if scope == "networkRequests"
        ]
        self.assertEqual(len(frames), 2)
        self.assertEqual(frames[1]["status"], 0)
        self.assertEqual(frames[1]["error"], "net::ERR_BLOCKED_BY_CLIENT")
        self.assertEqual(stats["pending"], {})

    def test_a_refused_fetch_error_subscription_keeps_the_pair(self):
        """Older endpoints know the pair and not the failure event; losing
        every network row over the one it lacks would be the worse trade."""
        module = fake_network_module()
        network = module.Network()
        capturer = SessionCapturer(RecordingTransport())
        manager = network._event_manager
        real_subscribe = manager.subscribe_to_event

        def failing_subscribe(bidi_event, contexts=None):
            if bidi_event == "network.fetchError":
                raise RuntimeError("unknown event")
            return real_subscribe(bidi_event, contexts)

        manager.subscribe_to_event = failing_subscribe

        with mock.patch.dict(
            sys.modules, {"selenium.webdriver.common.bidi.network": module}
        ):
            with self.assertLogs("selenium_devtools.bidi", level="WARNING") as logs:
                attached = bidi._attach_network(
                    NewSeleniumDriver(network, []), capturer
                )

        self.assertTrue(attached)
        self.assertEqual(
            sorted(manager.subscribed),
            [
                "network.beforeRequestSent",
                "network.responseCompleted",
                "network.responseStarted",
            ],
        )
        self.assertTrue(any("fetchError" in line for line in logs.output))
        self._dispatch(network, "network.beforeRequestSent", {
            "request": {"request": "R1", "url": "https://x/a", "method": "GET"},
            "timestamp": 1000,
        })
        self.assertEqual(
            len([b for s, b in capturer._tx.sent if s == "networkRequests"]), 1
        )

    def test_a_subscription_serves_the_session_once_a_request_arrives(self):
        module = fake_network_module()
        network = module.Network()
        stats = {}

        with mock.patch.dict(
            sys.modules, {"selenium.webdriver.common.bidi.network": module}
        ):
            bidi._attach_network(
                NewSeleniumDriver(network, []), SessionCapturer(RecordingTransport()), stats
            )

        # Subscribed, nothing delivered yet: the page's rows are still the capture.
        self.assertFalse(bidi.network_serving(stats))
        self._dispatch(network, "network.beforeRequestSent", {
            "request": {"request": "R1", "url": "https://x/a.js", "method": "GET"},
            "timestamp": 1000,
        })
        self.assertTrue(bidi.network_serving(stats))

    def test_a_subscription_abandoned_at_its_ceiling_never_serves(self):
        # A request delivered before the ceiling must not withhold the page's own rows once the setup is abandoned.
        module = fake_network_module()
        network = module.Network()
        stats = {}
        cancelled = threading.Event()

        with mock.patch.dict(
            sys.modules, {"selenium.webdriver.common.bidi.network": module}
        ):
            bidi._attach_network(
                NewSeleniumDriver(network, []),
                SessionCapturer(RecordingTransport()),
                stats,
                cancelled,
            )
        self._dispatch(network, "network.beforeRequestSent", {
            "request": {"request": "R1", "url": "https://x/a.js", "method": "GET"},
            "timestamp": 1000,
        })
        self.assertTrue(bidi.network_serving(stats))
        cancelled.set()
        self.assertFalse(bidi.network_serving(stats))

    def test_both_events_are_subscribed_and_counted(self):
        # Registering on the connection directly bypasses selenium's own
        # bookkeeping, so the subscribe and the callback count are done
        # explicitly — without the count, another consumer removing their
        # handler would unsubscribe the event out from under us.
        module = fake_network_module()
        network = module.Network()

        with mock.patch.dict(
            sys.modules, {"selenium.webdriver.common.bidi.network": module}
        ):
            bidi._attach_network(
                NewSeleniumDriver(network, []), SessionCapturer(RecordingTransport())
            )

        manager = network._event_manager
        expected = [
            "network.beforeRequestSent",
            "network.fetchError",
            "network.responseCompleted",
            "network.responseStarted",
        ]
        self.assertEqual(sorted(manager.subscribed), expected)
        self.assertEqual(sorted(event for event, _ in manager.tracked), expected)

    def test_nothing_another_subscriber_reads_is_written(self):
        """The adapter's deserializer must never be visible to anyone else.

        Publishing it into the shared per-event map would be the public-API
        route, but there is no safe window: the swap has to span the websocket
        subscribe inside `add_event_handler`, and any handler registered during
        that round trip would close over ours and receive dicts where it expects
        selenium's generated objects.
        """
        module = fake_network_module()
        network = module.Network()

        configs_before = dict(module.Network.EVENT_CONFIGS)
        wrappers = network._event_manager._event_wrappers
        wrappers_before = dict(wrappers)

        with mock.patch.dict(
            sys.modules, {"selenium.webdriver.common.bidi.network": module}
        ):
            self.assertTrue(
                bidi._attach_network(
                    NewSeleniumDriver(network, []), SessionCapturer(RecordingTransport())
                )
            )

        self.assertEqual(module.Network.EVENT_CONFIGS, configs_before)
        # Identity, not equality: the very objects are untouched, so a handler
        # registered at ANY time behaves exactly as it would have.
        self.assertEqual(wrappers, wrappers_before)
        for event, wrapper in wrappers_before.items():
            self.assertIs(wrappers[event], wrapper)

    def test_a_concurrent_subscriber_still_gets_selenium_deserializer(self):
        """The race Greptile raised, made concrete: someone else registering for
        the SAME event still gets the generated object, not our dict."""
        module = fake_network_module()
        network = module.Network()
        seen = []

        with mock.patch.dict(
            sys.modules, {"selenium.webdriver.common.bidi.network": module}
        ):
            bidi._attach_network(
                NewSeleniumDriver(network, []), SessionCapturer(RecordingTransport())
            )
            # Selenium's own registration, for an event the adapter also holds.
            network.add_event_handler("before_request_sent", seen.append)

        self._dispatch(network, "network.beforeRequestSent", {
            "request": {"request": "R1", "url": "https://x/a.js", "method": "GET"},
            "initiator": {"type": "script"}, "timestamp": 1000,
        })

        self.assertEqual(len(seen), 1)
        # The generated dataclass, with attribute access intact — NOT a dict.
        self.assertIsInstance(seen[0], module.BeforeRequestSentParameters)
        self.assertEqual(seen[0].initiator, {"type": "script"})

    def test_a_half_subscribed_pair_captures_nothing(self):
        """The first registration succeeding and the second failing must not
        leave capture half-on.

        beforeRequestSent alone emits a pending frame per request that only
        responseCompleted finalizes, so the Network tab would fill with requests
        stuck pending and the pending map would grow for the rest of the session
        — while attach() reported failure and the caller believed nothing was
        capturing.
        """
        module = fake_network_module()
        network = module.Network()
        capturer = SessionCapturer(RecordingTransport())

        real_subscribe = network._event_manager.subscribe_to_event

        def failing_subscribe(bidi_event, contexts=None):
            if bidi_event == "network.responseCompleted":
                raise RuntimeError("websocket went away")
            return real_subscribe(bidi_event, contexts)

        network._event_manager.subscribe_to_event = failing_subscribe

        with mock.patch.dict(
            sys.modules, {"selenium.webdriver.common.bidi.network": module}
        ):
            with self.assertLogs("selenium_devtools.bidi", level="WARNING"):
                attached = bidi._attach_network(
                    NewSeleniumDriver(network, []), capturer
                )

        self.assertFalse(attached)

        manager = network._event_manager
        # Nothing left behind. An abandoned callback would keep the event's
        # callback count above zero, so a later consumer removing THEIR handler
        # would no longer unsubscribe and the browser would keep sending it.
        self.assertEqual(manager.conn.callbacks.get("network.beforeRequestSent"), [])
        self.assertEqual(manager.tracked, [])
        self.assertNotIn("network.beforeRequestSent", manager.subscribed)

        # And no data even if something did survive: the flag is the guarantee,
        # the unwind is best-effort.
        self._dispatch(network, "network.beforeRequestSent", {
            "request": {"request": "R1", "url": "https://x/a.js", "method": "GET"},
            "timestamp": 1000,
        })
        frames = [s for s, _ in capturer._tx.sent if s == "networkRequests"]
        self.assertEqual(frames, [])

    def test_a_failure_mid_registration_unwinds_the_in_flight_callback(self):
        """The callback is installed before the steps that can raise, so the
        registration that FAILED is the one most easily missed.

        Recording it only after subscribing leaves it on the connection with
        nothing referencing it, and a session that re-attaches accumulates one
        more on every failure.
        """
        module = fake_network_module()
        network = module.Network()
        manager = network._event_manager

        # Fails on the FIRST event, i.e. part-way through its own registration
        # rather than after an earlier one completed.
        def failing_subscribe(bidi_event, contexts=None):
            raise RuntimeError("websocket went away")

        manager.subscribe_to_event = failing_subscribe

        with mock.patch.dict(
            sys.modules, {"selenium.webdriver.common.bidi.network": module}
        ):
            with self.assertLogs("selenium_devtools.bidi", level="WARNING"):
                attached = bidi._attach_network(
                    NewSeleniumDriver(network, []), SessionCapturer(RecordingTransport())
                )

        self.assertFalse(attached)
        self.assertEqual(
            [entries for entries in manager.conn.callbacks.values() if entries], []
        )
        # Never tracked, because add_callback_to_tracking is after the failure —
        # so the unwind's own steps must tolerate having nothing to remove.
        self.assertEqual(manager.tracked, [])

    def test_an_unwind_never_takes_down_a_live_subscription(self):
        """`unsubscribe_from_event` only fires with no callbacks left, so another
        consumer already listening to the same event keeps theirs."""
        module = fake_network_module()
        network = module.Network()
        manager = network._event_manager

        # A consumer subscribed before the adapter attaches.
        manager.subscribe_to_event("network.beforeRequestSent")
        manager.add_callback_to_tracking("network.beforeRequestSent", 999)

        def failing_subscribe(bidi_event, contexts=None):
            if bidi_event == "network.responseCompleted":
                raise RuntimeError("websocket went away")
            manager.subscribed.append(bidi_event)

        manager.subscribe_to_event = failing_subscribe

        with mock.patch.dict(
            sys.modules, {"selenium.webdriver.common.bidi.network": module}
        ):
            with self.assertLogs("selenium_devtools.bidi", level="WARNING"):
                bidi._attach_network(
                    NewSeleniumDriver(network, []), SessionCapturer(RecordingTransport())
                )

        self.assertIn("network.beforeRequestSent", manager.subscribed)
        self.assertIn(("network.beforeRequestSent", 999), manager.tracked)

    def test_a_selenium_without_the_event_api_is_reported_not_silent(self):
        """There is no second path to fall back to, so a selenium that cannot
        provide this has to say so. Silence here is an empty Network tab with no
        stated cause, which is the failure this whole port exists to end."""
        module = fake_network_module(with_event_manager=False)

        with mock.patch.dict(
            sys.modules, {"selenium.webdriver.common.bidi.network": module}
        ):
            self.assertFalse(bidi.supports_event_handler_api())
            with self.assertLogs("selenium_devtools.bidi", level="WARNING") as logs:
                # `.network` is never reached: the check happens before it.
                attached = bidi._attach_network(
                    NewSeleniumDriver(None, []), SessionCapturer(RecordingTransport())
                )

        self.assertFalse(attached)
        self.assertIn("network capture", "\n".join(logs.output))

    def test_the_regenerated_layer_selects_the_event_handler_path(self):
        module = fake_network_module()
        with mock.patch.dict(
            sys.modules, {"selenium.webdriver.common.bidi.network": module}
        ):
            self.assertTrue(bidi.supports_event_handler_api())

        # Detection alone must not touch anything — the caller uses it to pick.
        self.assertNotIn("devtools_before_request_sent", module.Network.EVENT_CONFIGS)


class TestTheTeardownSummary(unittest.TestCase):
    """One line at the end instead of one per request.

    `_WATCH` raises this package's logger to DEBUG so its records reach the
    dashboard Console, which means a per-event debug line is a Console line per
    request — beside a Network tab already listing every one of them."""

    def test_a_clean_run_reports_only_the_count(self):
        self.assertEqual(
            bidi.network_summary({"captured": 13, "pending": {}}),
            "network: 13 request(s) captured",
        )

    def test_requests_without_a_response_are_called_out(self):
        # The count is the cheap half. This is the half the Network tab cannot
        # show: a request whose response never arrived.
        summary = bidi.network_summary({"captured": 5, "pending": {"R7": {}, "R8": {}}})

        self.assertIn("5 request(s) captured", summary)
        self.assertIn("2 still awaiting a response", summary)

    def test_nothing_captured_and_nothing_pending_says_nothing(self):
        # A session that made no requests should not add a line to the Console.
        self.assertIsNone(bidi.network_summary({"captured": 0, "pending": {}}))
        self.assertIsNone(bidi.network_summary({}))
        self.assertIsNone(bidi.network_summary(None))

    def test_the_counts_come_from_real_capture(self):
        module = fake_network_module()
        network = module.Network()
        stats = {}

        with mock.patch.dict(
            sys.modules, {"selenium.webdriver.common.bidi.network": module}
        ):
            bidi._attach_network(
                NewSeleniumDriver(network, []), SessionCapturer(RecordingTransport()), stats
            )

        for request_id in ("R1", "R2"):
            TestTheEventManagerPath._dispatch(
                network, "network.beforeRequestSent",
                {"request": {"request": request_id, "url": "https://x/a", "method": "GET"},
                 "timestamp": 1000},
            )
        # Only one of the two answers.
        TestTheEventManagerPath._dispatch(
            network, "network.responseCompleted",
            {"request": {"request": "R1"}, "timestamp": 1200,
             "response": {"status": 200}},
        )

        self.assertEqual(bidi.network_summary(stats),
                         "network: 1 request(s) captured, 1 still awaiting a response "
                         "at teardown")


class TestEventParams(unittest.TestCase):
    def test_a_raw_dict_is_its_own_params(self):
        self.assertEqual(bidi.event_params({"request": {}}), {"request": {}})

    def test_anything_else_degrades_to_empty(self):
        # The value comes from selenium's dispatch, so a release that hands the
        # callback an object must become a warning from _incomplete_event, not
        # an AttributeError raised inside the handler.
        self.assertEqual(bidi.event_params(object()), {})
        self.assertEqual(
            bidi.event_params(types.SimpleNamespace(params={"request": {}})), {}
        )


class TestADegradedEventIsReported(unittest.TestCase):
    """If a future selenium reinstates a typed class for these events, the
    request is stripped and nothing can be correlated. That must not look like
    a quiet network-free page — it is the failure this port exists to end."""

    def setUp(self):
        bidi._reported_incomplete.clear()

    def test_an_event_without_a_request_warns(self):
        with self.assertLogs("selenium_devtools.bidi", level="WARNING") as logs:
            self.assertTrue(bidi._incomplete_event({"initiator": {}}, "network.x"))

        self.assertIn("cannot be correlated", "\n".join(logs.output))

    def test_it_warns_once_per_event_not_once_per_request(self):
        # The condition is a property of the selenium build, not of a request:
        # warning per event would put one line per HTTP request into the user's
        # console and bury the message.
        with self.assertLogs("selenium_devtools.bidi", level="WARNING") as logs:
            for _ in range(5):
                self.assertTrue(bidi._incomplete_event({}, "network.x"))

        self.assertEqual(len(logs.output), 1)

    def test_each_event_type_reports_separately(self):
        with self.assertLogs("selenium_devtools.bidi", level="WARNING") as logs:
            bidi._incomplete_event({}, "network.beforeRequestSent")
            bidi._incomplete_event({}, "network.responseCompleted")

        self.assertEqual(len(logs.output), 2)

    def test_a_complete_event_is_silent(self):
        self.assertFalse(bidi._incomplete_event({"request": {"request": "R"}}, "network.x"))


class TestWhyNetworkCaptureIsOff(unittest.TestCase):
    """pyproject requires the selenium that carries the BiDi event API, but a
    user can still be below it — an existing environment, a transitive pin, a
    resolver that backed off. The bare failure is then an AttributeError about a
    generated attribute, which reads like a broken install rather than a floor."""

    def test_a_selenium_below_the_floor_is_named_as_the_cause(self):
        major, minor = bidi.SELENIUM_MINIMUM_VERSION
        # A supported interpreter, so the remedy is the selenium upgrade. Below
        # the python floor the message says something different — see
        # TestTheRemedyIsPossible.
        with mock.patch.object(
            bidi, "selenium_version", return_value=(major, minor - 1)
        ), mock.patch.object(bidi.sys, "version_info", (3, 12, 0)):
            reason = bidi.network_unavailable_reason(AttributeError("no attribute"))

        self.assertIn(f"{major}.{minor - 1} is installed", reason)  # what they have
        self.assertIn(f">= {major}.{minor}", reason)  # what is needed
        self.assertIn("pip install --upgrade", reason)  # how to fix it
        # The half that still works, or this reads as total loss.
        self.assertIn("Console", reason)

    def test_a_failure_on_a_supported_selenium_reports_the_exception(self):
        # At or above the floor the version is NOT the cause, so blaming it would
        # send the reader somewhere with no answer.
        with mock.patch.object(
            bidi, "selenium_version", return_value=bidi.SELENIUM_MINIMUM_VERSION
        ):
            reason = bidi.network_unavailable_reason(RuntimeError("no bidi socket"))

        self.assertIn("no bidi socket", reason)
        self.assertNotIn("pip install --upgrade", reason)



class TestAnswersComePromptly(unittest.TestCase):
    """Selenium sleeps its interval between looks for each BiDi answer, and a session's setup sends a dozen."""

    def _interval_after(self, interval):
        config = types.SimpleNamespace(websocket_interval=interval)
        bidi.answer_promptly(types.SimpleNamespace(command_executor=types.SimpleNamespace(client_config=config)))
        return config.websocket_interval

    def test_seleniums_default_is_shortened(self):
        self.assertEqual(self._interval_after(0.1), 0.005)

    def test_an_interval_the_user_chose_is_kept(self):
        self.assertEqual(self._interval_after(0.5), 0.5)

    def test_a_driver_without_the_setting_is_left_alone(self):
        bidi.answer_promptly(types.SimpleNamespace(command_executor=None))


class TestAClosingSessionWaitsForNoAnswer(unittest.TestCase):
    def _waited(self, timeout):
        waited = []
        connection = types.SimpleNamespace(response_wait_timeout=timeout)
        connection.close = lambda: waited.append(connection.response_wait_timeout)
        bidi._close_promptly(connection)
        connection.close()
        return waited

    def test_seleniums_answer_timeout_is_not_waited_out(self):
        self.assertEqual(self._waited(10), [0.5])

    def test_a_shorter_one_is_kept(self):
        self.assertEqual(self._waited(0.1), [0.1])

    def test_a_driver_with_no_socket_is_left_alone(self):
        bidi._close_promptly(None)


if __name__ == "__main__":
    unittest.main()


class TestTheRemedyIsPossible(unittest.TestCase):
    """The advice has to be actionable. Below the python floor no selenium at or
    above the version floor will install at all, so telling the reader to upgrade
    selenium sends them in a circle."""

    def test_on_a_supported_python_it_advises_the_upgrade(self):
        major, minor = bidi.SELENIUM_MINIMUM_VERSION
        with mock.patch.object(bidi, "selenium_version", return_value=(major, minor - 1)), \
             mock.patch.object(bidi.sys, "version_info", (3, 12, 0)):
            reason = bidi.network_unavailable_reason(AttributeError("x"))

        self.assertIn("pip install --upgrade", reason)

    def test_below_the_python_floor_it_says_the_upgrade_is_impossible(self):
        major, minor = bidi.SELENIUM_MINIMUM_VERSION
        with mock.patch.object(bidi, "selenium_version", return_value=(major, minor - 1)), \
             mock.patch.object(bidi.sys, "version_info", (3, 9, 6)):
            reason = bidi.network_unavailable_reason(AttributeError("x"))

        self.assertNotIn("pip install --upgrade", reason)
        self.assertIn("requires Python", reason)
        self.assertIn("3.9.6", reason)  # what they are on
