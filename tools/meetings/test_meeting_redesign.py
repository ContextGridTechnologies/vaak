"""Exercise the proposed screens in isolated browsers, with no device or user data."""

import argparse
import re
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
SCREENS = ("home", "prompt", "recording", "quiet", "saved", "clip", "settings")


def exercise(page, url):
    def open_screen(screen):
        page.goto("about:blank")
        page.goto(f"{url}#{screen}")
        expect(page.locator("#page")).to_be_visible()

    def action(name):
        return page.locator(f'[data-action="{name}"]:visible').first

    def click(name):
        action(name).click()

    open_screen("home")
    main = page.locator("#page")
    expect(main).not_to_contain_text("Google Meet")
    expect(action("record")).to_be_in_viewport()
    expect(action("source")).to_contain_text("Mic + computer audio")
    expect(page.locator(".row").nth(3)).to_be_in_viewport(ratio=1)
    click("source")
    click("tab")
    expect(action("record")).to_have_count(0)
    click("share")
    expect(page.locator("#dialog")).to_be_visible()
    page.keyboard.press("Escape")
    expect(page.locator("#timer")).to_have_count(0)
    expect(action("share")).to_be_visible()
    click("source")
    click("mic")
    expect(action("record")).to_be_disabled()
    page.locator("#consent").check()
    expect(action("record")).to_be_enabled()
    click("source")
    click("computer")
    print("PASS source choices, permission and no automatic switch after cancelling Share")
    click("record")
    timer = page.locator("#timer")
    expect(timer).to_be_visible()
    expect(action("share")).to_have_count(0)
    click("mute")
    click("compact")
    expect(main).not_to_contain_text("Google Meet")
    click("pause")
    paused = timer.inner_text()
    page.wait_for_timeout(1100)
    expect(timer).to_have_text(paused)
    click("expand")
    click("pause")
    expect(action("mute")).to_have_accessible_name(re.compile("unmute", re.I))
    expect(timer).not_to_have_text(paused)
    click("stop")
    expect(main).to_contain_text(re.compile("just saved", re.I))
    expect(main).not_to_contain_text("Google Meet")
    click("rename")
    name = page.locator("#name")
    expect(name).to_be_focused()
    name.fill("Design sync")
    click("save-name")
    expect(main).to_contain_text("Design sync")
    click("play")
    click("play")
    click("home")
    click("open")
    expect(main).to_contain_text("Design sync")
    click("home")
    click("more")
    click("delete")
    page.keyboard.press("Escape")
    expect(page.locator(".row").first).to_contain_text("Design sync")
    print("PASS direct recording, mute, pause, resume, save, rename and playback")

    open_screen("prompt")
    click("prompt-record")
    for control in ("mute", "pause", "stop"):
        expect(action(control)).to_be_visible()
    click("stop")
    expect(main).to_contain_text("Google Meet")
    for choice in ("skip", "remind"):
        open_screen("prompt")
        click(choice)
        expect(timer).to_have_count(0)
        expect(page.locator(".float")).to_have_count(0)
        expect(page.locator(".call")).to_be_visible()
    print("PASS prompt, compact controls, skip and reminder")

    open_screen("quiet")
    expect(main).to_contain_text(re.compile("windows|output", re.I))
    click("mute")
    expect(page.locator(".noSignal")).to_be_visible()
    expect(main).to_contain_text("Silence")
    click("stop")
    expect(main).to_contain_text(re.compile("quiet|no computer|no sound", re.I))
    click("home")
    expect(page.locator(".row").first).to_contain_text("No computer sound detected")
    open_screen("settings")
    prompts = page.locator("#prompts")
    original = prompts.is_checked()
    prompts.set_checked(not original)
    expect(prompts).to_be_checked(checked=not original)
    click("apply")
    page.locator('footer a[href="#prompt"]').click()
    expect(page.locator(".call")).to_be_visible()
    expect(action("prompt-record")).to_have_count(0)
    expect(timer).to_have_count(0)
    print("PASS quiet warning survives saving and preferences never start recording")

    open_screen("clip")
    bounds = page.locator(".span").bounding_box()
    for field, edge, delta in (("#from", 0, -40), ("#to", bounds["width"], 47)):
        x = bounds["x"] + edge
        y = bounds["y"] + bounds["height"] / 2
        current = page.locator(field).input_value()
        page.mouse.move(x, y)
        page.mouse.down()
        page.mouse.move(x + delta, y, steps=6)
        page.mouse.up()
        expect(page.locator(field)).not_to_have_value(current)
    page.locator("#from").fill("00:20")
    page.locator("#to").fill("00:10")
    expect(action("export-clip")).to_be_disabled()
    page.locator("#to").fill("00:35")
    expect(action("export-clip")).to_be_enabled()
    expect(action("export-clip")).to_contain_text("00:15")
    expect(action("export")).to_have_count(0)
    click("preview")
    click("export-clip")
    expect(page.locator("#toast")).to_contain_text("00:15")
    print("PASS both clip handles, invalid range blocked and 15-second clip simulated")

    for width, height in ((1043, 771), (1366, 768), (768, 900), (375, 800), (320, 640)):
        page.set_viewport_size({"width": width, "height": height})
        for screen in SCREENS:
            open_screen(screen)
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), (screen, width)
    print("PASS 7 screens at 5 window sizes")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--local", action="store_true", help="Test preview.py --redesign")
    local = parser.parse_args().local
    url = "http://127.0.0.1:4174/" if local else (ROOT / "docs/MEETINGS-REDESIGN.html").as_uri()
    with sync_playwright() as p:
        for channel in ("chrome", "msedge"):
            browser = p.chromium.launch(channel=channel, headless=True, args=[
                "--disable-background-networking", "--disable-audio-output",
                "--deny-permission-prompts", "--disable-extensions",
            ])
            try:
                print(channel, browser.version, flush=True)
                page = browser.new_page(viewport={"width": 1043, "height": 771},
                                        offline=not local, permissions=[], service_workers="block",
                                        reduced_motion="reduce")
                page.set_default_timeout(3500)
                errors = []
                page.on("pageerror", lambda e: errors.append(str(e)))
                page.on("download", lambda _: errors.append("unexpected download"))
                page.on("request", lambda r: errors.append(r.url) if r.url.split("#")[0] != url else None)
                if local:
                    page.route("**/*", lambda r: r.continue_() if r.request.url == url else r.abort())
                exercise(page, url)
                assert not errors, errors
                print("PASS no page errors, downloads or additional requests", flush=True)
            finally:
                browser.close()
