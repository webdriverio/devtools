"""Starts the racy site (``examples/race-site``) for the run, on ``RACE_PORT`` or 4570, and gives each test a browser."""

import os
import socket
import subprocess
import time
from pathlib import Path

import pytest
from selenium import webdriver
from selenium.webdriver.chrome.options import Options

SERVER = Path(__file__).resolve().parents[2] / "race-site" / "server.mjs"
PORT = int(os.environ.get("RACE_PORT") or 4570)


def _listening(port):
    with socket.socket() as probe:
        return probe.connect_ex(("127.0.0.1", port)) == 0


@pytest.fixture(scope="session")
def race_url():
    # A site already up on the port (another run, a rerun of this one) is used as it is.
    site = None if _listening(PORT) else subprocess.Popen(
        ["node", str(SERVER)], env={**os.environ, "RACE_PORT": str(PORT)}
    )
    deadline = time.monotonic() + 10
    while not _listening(PORT):
        if time.monotonic() > deadline:
            raise RuntimeError(f"the racy site did not start on port {PORT}")
        time.sleep(0.05)
    yield f"http://127.0.0.1:{PORT}/"
    if site is not None:
        site.terminate()


@pytest.fixture
def driver():
    options = Options()
    options.add_argument("--headless=new")  # drop this line to watch the browser
    drv = webdriver.Chrome(options=options)
    yield drv
    drv.quit()
