"""Tests in three browsers at once, on one dashboard: ``pnpm demo:python:parallel``.

pytest-xdist hands these tests to three workers. Each worker streams to the same
dashboard, and every command stays under the test that ran it.
"""

import os

import pytest
from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.support import expected_conditions as EC
from selenium.webdriver.support.ui import Select, WebDriverWait

BASE_URL = (
    os.environ.get("DEVTOOLS_EXAMPLE_BASE_URL") or "https://the-internet.herokuapp.com"
).rstrip("/")


@pytest.fixture
def driver():
    options = webdriver.ChromeOptions()
    options.add_argument("--headless=new")
    # Chrome's password-leak check stops all input to a tab after this demo
    # password is submitted; see examples/CLAUDE.md.
    options.add_argument(
        "--host-resolver-rules=MAP passwordsleakcheck-pa.googleapis.com 127.0.0.1"
    )
    drv = webdriver.Chrome(options=options)
    yield drv
    drv.quit()


def _log_in(driver, password):
    driver.get(f"{BASE_URL}/login")
    driver.find_element(By.ID, "username").send_keys("tomsmith")
    driver.find_element(By.ID, "password").send_keys(password)
    driver.find_element(By.CSS_SELECTOR, 'button[type="submit"]').click()
    flash = WebDriverWait(driver, 5).until(
        EC.visibility_of_element_located((By.ID, "flash"))
    )
    return flash.text


class TestLogin:
    def test_logs_in(self, driver):
        flash = _log_in(driver, "SuperSecretPassword!")
        assert "You logged into a secure area" in flash

    def test_fails_on_purpose(self, driver):
        flash = _log_in(driver, "not-the-password")
        assert "You logged into a secure area" in flash


def test_ticks_both_boxes(driver):
    driver.get(f"{BASE_URL}/checkboxes")
    boxes = driver.find_elements(By.CSS_SELECTOR, "#checkboxes input")
    for box in boxes:
        if not box.is_selected():
            box.click()
    assert all(box.is_selected() for box in boxes)


@pytest.mark.parametrize("option", ["Option 1", "Option 2"])
def test_picks(driver, option):
    driver.get(f"{BASE_URL}/dropdown")
    dropdown = Select(driver.find_element(By.ID, "dropdown"))
    dropdown.select_by_visible_text(option)
    assert dropdown.first_selected_option.text == option
