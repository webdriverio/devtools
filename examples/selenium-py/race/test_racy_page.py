"""A test that fails in about half its runs because of the ORDER its page sees events in, not the data.

The racy site answers /user and /settings after random delays. The greeting breaks when /settings answers first,
the welcome when the button is clicked before /user answers. See examples/README.md for replaying a failure.
"""

from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import WebDriverWait


def test_greets_and_welcomes_the_user(driver, race_url):
    driver.get(race_url)
    button = driver.find_element(By.CSS_SELECTOR, "#continue")
    WebDriverWait(driver, 5).until(lambda d: button.is_enabled())
    button.click()
    welcome = driver.find_element(By.CSS_SELECTOR, "#welcome").text
    greeting = WebDriverWait(driver, 5).until(lambda d: d.find_element(By.CSS_SELECTOR, "#greeting").text or None)

    assert welcome == "Welcome, Ada"
    assert greeting == "Hello Ada"
