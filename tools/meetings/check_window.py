"""Windows-only companion to the opt-in guarded tab test. All call pages are offline fixtures."""
import ctypes
import os
import re
import sys
import time
from urllib.parse import urldefrag

from playwright.sync_api import sync_playwright

CALL = "https://meet.google.com/abc-defg-hij"
NEXT_CALL = "https://meet.google.com/xyz-uvwx-abc"
OTHER = "https://example.invalid/not-a-call"


def wait_for_test_window(browser, helper):
    # Windows can leave the calling terminal in front. Require the isolated browser,
    # without selecting a tab or accepting any browser prompt for the user.
    session = browser.new_browser_cdp_session()
    processes = session.send("SystemInfo.getProcessInfo")["processInfo"]
    pid = next(row["id"] for row in processes if row["type"] == "browser")
    session.detach()
    user32 = ctypes.WinDLL("user32")
    user32.GetForegroundWindow.restype = ctypes.c_void_p
    user32.GetWindowThreadProcessId.argtypes = (ctypes.c_void_p, ctypes.POINTER(ctypes.c_ulong))
    helper.evaluate('document.title = "Vaak test capture fixture"')
    print("Activate the Vaak test capture fixture window if it is not in front.", flush=True)
    until = time.monotonic() + 40
    restored = False
    while time.monotonic() < until:
        owner = ctypes.c_ulong()
        user32.GetWindowThreadProcessId(user32.GetForegroundWindow(), ctypes.byref(owner))
        if owner.value == pid:
            return
        if not restored:
            # A visible test tab can have document focus while Windows keeps another app in front.
            client = helper.context.new_cdp_session(helper)
            window = client.send("Browser.getWindowForTarget")["windowId"]
            for state in ("minimized", "normal"):
                client.send("Browser.setWindowBounds", {"windowId": window, "bounds": {"windowState": state}})
                helper.wait_for_timeout(250)
            client.detach()
            restored = True
        helper.wait_for_timeout(120)
    raise AssertionError("The isolated test window never received focus")


def run(url, case):
    if not re.fullmatch(r"http://127\.0\.0\.1:\d{1,5}/#[0-9a-f]{32}", url):
        raise ValueError("Run through the native test.")
    host = urldefrag(url)[0]
    channel = os.environ.get("VAAK_MEET_TEST_BROWSER", "chrome")
    assert channel in ("chrome", "msedge")
    with sync_playwright() as p:
        # UI Automation requires native windows. Do not use a personal profile or play sound.
        browser = p.chromium.launch(channel=channel, headless=False,
            ignore_default_args=["--mute-audio"],
            args=["--disable-audio-output", "--deny-permission-prompts",
                  "--auto-select-tab-capture-source-by-title=VaakLocalTarget8372",
                  "--autoplay-policy=no-user-gesture-required", "--disable-background-networking",
                  "--no-first-run", "--disable-sync", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
                  "--proxy-server=http://127.0.0.1:9", "--window-size=890,660"])
        try:
            context = browser.new_context(service_workers="block", no_viewport=True)
            context.set_default_timeout(9000)

            def serve(route):
                if route.request.url == host:
                    route.continue_()
                elif route.request.url in (CALL, NEXT_CALL, OTHER) and route.request.resource_type == "document":
                    route.fulfill(content_type="text/html", body=(
                        "<title>VaakLocalTarget8372</title><button>Turn on microphone</button><button>Leave call</button>"
                        "<script>const ctx = new AudioContext(), osc = ctx.createOscillator();"
                        "osc.frequency.value = location.pathname === '/abc-defg-hij' ? 800 : 2100;"
                        "osc.connect(ctx.destination);osc.start();</script>"))
                else:
                    route.abort()

            context.route("**/*", serve)
            target = context.new_page()
            target.goto(OTHER if case == "wrong" else CALL)
            target.wait_for_function("ctx.currentTime > 0.15")
            helper = context.new_page()
            helper.goto(url)
            wait_for_test_window(browser, helper)
            helper.get_by_role("button", name="Choose Meet tab").click()
            # The helper must focus the captured surface on its own. Do not bring the call forward.
            if case == "wrong":
                helper.get_by_role("heading", name="Could not confirm a Google Meet call").wait_for()
            else:
                helper.get_by_role("heading", name="Recording shared tab").wait_for()
                target.wait_for_timeout(1550)
                if case == "leave":
                    target.evaluate("""() => {
                        document.body.innerHTML = '<button>Rejoin</button><button>Return to home screen</button>';
                        osc.frequency.value = 2100;
                    }""")
                elif case == "navigate":
                    target.goto(OTHER)
                elif case == "replace":
                    # Switch calls in place, preserving origin, document and controls.
                    target.evaluate("""url => {
                        history.pushState(null, "", url);
                        osc.frequency.value = 2100;
                    }""", NEXT_CALL)
                else:
                    raise ValueError("Invalid test scenario")
                helper.get_by_role("heading", name="Call no longer detected").wait_for()
            print("Checked", case, "in", channel, browser.version, flush=True)
        finally:
            browser.close()


if __name__ == "__main__":
    run(sys.stdin.readline().strip(), sys.argv[1])
