"""``DEVTOOLS_MODE=trace`` switches this example to trace mode through the hook of the sibling ``pytest`` example."""

from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

_spec = spec_from_file_location(
    "devtools_mode_switch", Path(__file__).resolve().parents[1] / "pytest" / "conftest.py"
)
_switch = module_from_spec(_spec)
_spec.loader.exec_module(_switch)

pytest_configure = _switch.pytest_configure
