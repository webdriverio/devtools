"""The selenium surface this adapter reaches past the public API for.

`tests/test_bidi.py` runs entirely on fakes, which is right for the mapping
logic but means a selenium upgrade that moves any of these attributes passes CI
green and degrades at runtime — console and network capture simply stop. Selenium
PR 17761 regenerates the BiDi layer from a shared schema, so the move is likely
rather than hypothetical.

These assert against the INSTALLED selenium, so they fail loudly on a bump. They
check shape only — no browser, no session — because the point is to detect a
rename or relocation, not to test selenium's behaviour.

That prediction was already history when these first ran: selenium 4.44 shipped
the regenerated layer, and CI (which resolves a newer selenium than the local
python could install) failed on the first run, on a breakage that had already
shipped. The adapter now targets that layer, and these guard it.

Skipped below the version the package requires, rather than failing: the floor
is declared in `pyproject.toml`, and a developer whose environment predates it
should be told these did not run, not handed a wall of failures about attributes
their selenium was never going to have. CI installs from that floor, so they run
where they matter.

Skipped when selenium is absent, which a real install no longer is: selenium is a
hard dependency in `pyproject.toml`, so `pip install -e .` brings a version at or
above the floor and these guards run. The skip remains for the case that made it
necessary — a checkout with nothing installed, where importing the package must
still work.
"""

import importlib.util
import inspect
import unittest
from unittest import mock

from selenium_devtools.constants import SELENIUM_MINIMUM_VERSION
from selenium_devtools.utils import selenium_version

# The first release whose generated network event classes declare `request`.
_FIRST_COMPLETE_EVENT_CLASSES = (4, 50)

_HAS_SELENIUM =importlib.util.find_spec("selenium") is not None
_BELOW_MINIMUM = selenium_version() < SELENIUM_MINIMUM_VERSION
_TOO_OLD = (
    f"selenium is below the {'.'.join(str(p) for p in SELENIUM_MINIMUM_VERSION)} "
    "this package requires"
)


@unittest.skipUnless(_HAS_SELENIUM, "selenium is not installed")
@unittest.skipIf(_BELOW_MINIMUM, _TOO_OLD)
class TestTheRegeneratedNetworkSurface(unittest.TestCase):
    """What `_subscribe_via_event_manager` needs to exist.

    `EVENT_CONFIGS` is a public class attribute and `add_event_handler` a public
    method, so this is a supported-API dependency rather than reaching inside.
    What is NOT public is that one deserializer is built per BiDi event and held
    in a map, which is what `_add_raw_event_handler` swaps and restores. That is
    the fragile part, and the shape assertions below are what would catch it
    changing."""

    def test_the_public_event_handler_api_is_present(self):
        from selenium.webdriver.common.bidi.network import Network

        self.assertTrue(callable(getattr(Network, "add_event_handler", None)))
        self.assertIsInstance(getattr(Network, "EVENT_CONFIGS", None), dict)

    def test_the_event_manager_carries_what_registration_calls(self):
        from selenium.webdriver.common.bidi._event_manager import _EventManager

        # `_add_raw_event_handler` is this class's own add_event_handler body
        # with the deserializer passed in rather than looked up, so it calls
        # exactly these. Private, and pinned for that reason.
        self.assertIn("conn", inspect.signature(_EventManager.__init__).parameters)
        for method in ("subscribe_to_event", "add_callback_to_tracking"):
            self.assertTrue(callable(getattr(_EventManager, method, None)), method)

    def test_a_registration_can_be_unwound(self):
        """A failed attach undoes what it did. Without these, an abandoned
        callback keeps the event's count above zero and a later consumer can
        never unsubscribe it."""
        from selenium.webdriver.common.bidi._event_manager import _EventManager
        from selenium.webdriver.remote.websocket_connection import WebSocketConnection

        self.assertTrue(callable(getattr(WebSocketConnection, "remove_callback", None)))
        for method in ("remove_callback_from_tracking", "unsubscribe_from_event"):
            self.assertTrue(callable(getattr(_EventManager, method, None)), method)

        # The unwind relies on this staying conditional: it must not tear down a
        # subscription another consumer still has callbacks on.
        source = inspect.getsource(_EventManager.unsubscribe_from_event)
        self.assertIn('entry["callbacks"]', source)

    def test_the_connection_deserializes_per_callback(self):
        """The property the whole design rests on: `add_callback` closes over the
        deserializer it is HANDED. If it ever resolved one per event instead, the
        adapter could no longer keep raw params to itself and would be back to
        publishing its own into shared state."""
        from selenium.webdriver.remote.websocket_connection import WebSocketConnection

        source = inspect.getsource(WebSocketConnection.add_callback)

        # The callback body must call from_json on the passed-in event object.
        self.assertIn("event.from_json", source)
        self.assertIn("event.event_class", source)

    def test_the_generated_event_classes_are_lossy_below_the_fix(self):
        """The reason raw `dict` configs are registered at all.

        Selenium below 4.50 declares only `initiator`, so its deserializer drops
        the request and timestamp. 4.50 models the full event, but the floor still
        admits the lossy releases, so the registration stays until it moves."""
        import dataclasses

        from selenium.webdriver.common.bidi.network import (
            BeforeRequestSentParameters,
        )

        if not dataclasses.is_dataclass(BeforeRequestSentParameters):
            self.skipTest("no longer a dataclass, registration needs rechecking")
        declared = {f.name for f in dataclasses.fields(BeforeRequestSentParameters)}
        assertion = (
            self.assertNotIn
            if selenium_version() < _FIRST_COMPLETE_EVENT_CLASSES
            else self.assertIn
        )
        assertion("request", declared)
        assertion("timestamp", declared)

    def test_the_floor_still_admits_a_lossy_selenium(self):
        """The tripwire for removing the raw registration. Once the floor reaches
        the first release whose generated classes carry the request, this fails
        and `_add_raw_event_handler` can go. It failing is good news, not a break.
        The typed objects rename top-level keys to snake_case, so dropping it also
        means reading `redirect_count` rather than `redirectCount`."""
        self.assertLess(SELENIUM_MINIMUM_VERSION, _FIRST_COMPLETE_EVENT_CLASSES)


@unittest.skipUnless(_HAS_SELENIUM, "selenium is not installed")
class TestTheChannelsThatSurvivedTheBiDiRegeneration(unittest.TestCase):
    """Console capture and the document-start preload go through `driver.script`,
    which 4.44's regeneration left alone. Deliberately NOT gated on the version
    floor, so these keep guarding on whatever selenium is installed."""

    def test_the_driver_exposes_the_bidi_channels(self):
        from selenium.webdriver.remote.webdriver import WebDriver

        # Properties on the class, so this needs no live session.
        self.assertIsInstance(getattr(WebDriver, "script", None), property)
        self.assertIsInstance(getattr(WebDriver, "network", None), property)

    def test_the_console_channel_keeps_its_handler_api(self):
        from selenium.webdriver.common.bidi.script import Script

        for method in ("add_console_message_handler", "add_javascript_error_handler"):
            self.assertTrue(hasattr(Script, method), method)

    def test_pin_registers_a_preload_without_a_browsing_context(self):
        """The document-start preload depends on `pin()` registering GLOBALLY so
        documents created later are covered. Its docstring says "current
        browsing context", but it forwards no `contexts` and BiDi reads that as
        every context. Undocumented, so pinned: if selenium ever scopes `pin`,
        this fails instead of the preload silently covering only the first
        document."""
        from unittest import mock

        from selenium.webdriver.common.bidi.script import Script

        seen = {}

        def fake_add(self, function_declaration, *args, **kwargs):
            seen["args"] = args
            seen["kwargs"] = kwargs
            return "id"

        # A bare instance: constructing a real Script needs a live driver, and
        # only the dispatch from pin() to _add_preload_script is under test.
        script = Script.__new__(Script)
        with mock.patch.object(Script, "_add_preload_script", fake_add):
            script.pin("async () => {}")

        self.assertEqual(seen["args"], ())
        self.assertIsNone(seen["kwargs"].get("contexts"))


_HAS_SCRIPT_FACADE = _HAS_SELENIUM and (
    importlib.util.find_spec("selenium.webdriver.remote.script") is not None
)

# What the adapter calls on whatever `driver.script` returns.
_SCRIPT_METHODS_USED = (
    "pin",
    "unpin",
    "add_console_message_handler",
    "add_javascript_error_handler",
)


@unittest.skipUnless(
    _HAS_SCRIPT_FACADE, "selenium predates remote.script.Script (before 4.53)"
)
class TestTheScriptFacade(unittest.TestCase):
    """From 4.53 `driver.script` returns `remote.script.Script`, a facade over
    the BiDi module class the tests above check. The facade forwards a name it
    does not define through a `__getattr__` that warns it is deprecated, so a
    method the adapter calls that moves there is on its way out."""

    def test_the_driver_returns_the_facade(self):
        from selenium.webdriver.remote.script import Script
        from selenium.webdriver.remote.webdriver import WebDriver

        returned = inspect.signature(WebDriver.script.fget).return_annotation
        self.assertIn(returned, (Script, "Script"))

    def test_the_facade_defines_every_method_the_adapter_calls(self):
        from selenium.webdriver.remote.script import Script

        for method in _SCRIPT_METHODS_USED:
            self.assertTrue(callable(vars(Script).get(method)), method)

    def test_pin_through_the_facade_registers_without_a_browsing_context(self):
        """The facade's `pin` must still reach the module's global registration,
        with no `contexts`, and `unpin` must remove what it returned."""
        import warnings
        from unittest import mock

        from selenium.webdriver.common.bidi.script import Script as BidiScript
        from selenium.webdriver.remote.script import Script

        from selenium_devtools.bidi_preload import register_collector_preload

        added, removed = [], []

        def fake_add(self, function_declaration, *args, **kwargs):
            added.append((function_declaration, args, kwargs))
            return f"preload-{len(added)}"

        def fake_remove(self, script_id):
            removed.append(script_id)

        facade = Script(BidiScript.__new__(BidiScript))
        driver = mock.Mock(caps={"webSocketUrl": "ws://127.0.0.1/session"})
        driver.script = facade
        with warnings.catch_warnings():
            warnings.simplefilter("error", DeprecationWarning)
            with mock.patch.object(BidiScript, "_add_preload_script", fake_add), \
                    mock.patch.object(BidiScript, "_remove_preload_script", fake_remove):
                self.assertTrue(register_collector_preload(driver, "void 0"))
                facade.unpin(facade.pin("async () => {}"))

        declaration, args, kwargs = added[0]
        self.assertIn("void 0", declaration)
        self.assertEqual(args, ())
        self.assertIsNone(kwargs.get("contexts"))
        self.assertEqual(removed, ["preload-2"])

    def test_the_console_handlers_reach_the_module_class(self):
        import warnings
        from unittest import mock

        from selenium.webdriver.remote.script import Script

        inner = mock.Mock()
        facade = Script(inner)
        console, error = object(), object()
        with warnings.catch_warnings():
            warnings.simplefilter("error", DeprecationWarning)
            facade.add_console_message_handler(console)
            facade.add_javascript_error_handler(error)

        inner.add_console_message_handler.assert_called_once_with(console)
        inner.add_javascript_error_handler.assert_called_once_with(error)


@unittest.skipUnless(_HAS_SELENIUM, "selenium is not installed")
class TestTheCapabilityTheAdapterInjects(unittest.TestCase):
    def test_the_bidi_capability_name_matches_selenium(self):
        # `_enable_bidi_capability` writes this into newSession capabilities, and
        # `options.web_socket_url = True` is how a user sets it. Both must mean
        # the same key or BiDi silently never opens.
        from selenium.webdriver.common.options import ArgOptions

        from selenium_devtools.constants import BIDI_CAPABILITY

        options = ArgOptions()
        options.web_socket_url = True

        self.assertIn(BIDI_CAPABILITY, options.to_capabilities())


class TestAlertsOnABidiSession(unittest.TestCase):
    """A BiDi session dismisses an alert as it opens unless told to leave it."""

    def request(self, capabilities):
        from selenium_devtools.instrumentation import _enable_bidi_capability

        with mock.patch.dict("os.environ", {"DEVTOOLS_BIDI": ""}):
            _enable_bidi_capability({"capabilities": capabilities})
        return capabilities["alwaysMatch"]

    def test_alerts_are_left_to_the_test(self):
        self.assertEqual(
            self.request({"alwaysMatch": {}, "firstMatch": [{}]}),
            {"webSocketUrl": True, "unhandledPromptBehavior": "ignore"},
        )

    def test_the_tests_own_choice_is_kept(self):
        own = {"unhandledPromptBehavior": "accept"}
        self.assertEqual(
            self.request({"alwaysMatch": dict(own)}), {"webSocketUrl": True, **own}
        )
        # Named again in alwaysMatch, the session would be refused.
        self.assertEqual(
            self.request({"alwaysMatch": {}, "firstMatch": [own]}), {"webSocketUrl": True}
        )

    def test_a_session_that_set_bidi_itself_is_left_alone(self):
        self.assertEqual(
            self.request({"alwaysMatch": {"webSocketUrl": False}}), {"webSocketUrl": False}
        )

    @unittest.skipUnless(_HAS_SELENIUM, "selenium is not installed")
    def test_an_unexpected_alert_is_dismissed_after_the_command_it_fails(self):
        from selenium.common.exceptions import UnexpectedAlertPresentException
        from selenium.webdriver.remote.command import Command
        from selenium_devtools import instrumentation

        class Driver:
            pass

        ours, theirs = Driver(), Driver()
        sent = []
        execute = lambda driver, command: sent.append((driver, command))  # noqa: E731
        with mock.patch.dict(instrumentation._state, {"alert_drivers": {ours}}):
            for driver in (ours, theirs):
                instrumentation._dismiss_unexpected_alert(
                    driver, execute, UnexpectedAlertPresentException("open")
                )
            instrumentation._dismiss_unexpected_alert(ours, execute, ValueError())
        self.assertEqual(sent, [(ours, Command.W3C_DISMISS_ALERT)])


if __name__ == "__main__":
    unittest.main()
