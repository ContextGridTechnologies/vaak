"""Offline checks for the design preview only. Run directly with Python Playwright."""
import argparse
from pathlib import Path


def exercise(page):
    from playwright.sync_api import expect

    def click(action):
        page.locator(f'[data-action="{action}"]').first.click()

    def choose(key, value):
        page.locator(f"#{key}").select_option(value)

    def title(text):
        expect(page.locator(".popup h2").first).to_have_text(text)

    def quiet():
        expect(page.locator(".popup")).to_have_count(0)
        expect(page.locator("#time")).to_have_count(0)

    def start():
        choose("method", "share")
        click("record")
        click("picker")
        click("share")
        title("Recording")

    def fits():
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        assert page.locator(".popup, .rules, .scene").evaluate_all(
            "items => items.every(el => el.scrollWidth <= el.clientWidth + 1)"
        )

    title("Record this meeting?")
    expect(page.locator("#method")).to_have_value("computer")
    expect(page.locator(".popup")).to_contain_text("other tabs and apps")
    click("record")
    title("Recording")
    expect(page.locator(".popup")).to_contain_text("Computer audio")
    expect(page.locator('[data-action="share"]')).to_have_count(0)
    click("quiet")
    expect(page.locator(".popup")).to_contain_text("Windows default output")
    click("stop")
    title("Saved on this device")
    click("done")
    quiet()
    print("PASS one click from the desktop prompt with explicit computer audio scope")
    click("reset")
    choose("method", "toolbar")
    expect(page.locator("#method")).to_have_value("toolbar")
    click("record")
    title("Recording")
    expect(page.locator('[data-action="share"]')).to_have_count(0)
    click("stop")
    title("Saved on this device")
    click("done")
    quiet()
    print("PASS optional toolbar action goes directly to recording and save")
    click("reset")
    for scenario in ["login", "lobby"]:
        choose("scenario", scenario)
        quiet()
        click("manual")
        expect(page.locator(".titlebar")).not_to_contain_text("Google Meet")
        click("recheck")
        expect(page.locator(".popup")).to_contain_text("No active call")
        click("join")
        title("Record this meeting?")
    print("PASS login and lobby stay quiet, manual check, join")

    choose("scenario", "muted")
    expect(page.locator(".popup")).to_contain_text("Muted in Meet")
    choose("future", "manual")
    title("Record this meeting?")
    start()
    expect(page.locator(".popup")).to_contain_text("Vaak mic on")
    click("details")
    expect(page.locator(".meter")).to_have_count(2)
    click("mute")
    expect(page.locator(".popup")).to_contain_text("Vaak mic muted")
    expect(page.locator(".audio")).to_contain_text("Meet and Vaak have separate mute controls.")
    expect(page.locator(".meter.off")).to_have_count(1)
    click("pause")
    title("Paused")
    expect(page.locator(".meter.off")).to_have_count(2)
    click("pause")
    expect(page.locator(".meter.off")).to_have_count(1)
    click("second")
    expect(page.locator(".popup")).to_contain_text("stays with the first call")
    click("quiet")
    expect(page.get_by_role("alert")).to_contain_text("No call sound")
    click("stop")
    title("Saved on this device")
    expect(page.locator(".popup h2").first).to_be_focused()
    click("done")
    quiet()
    click("next")
    quiet()
    click("manual")
    title("Record this meeting?")
    print("PASS preference affects future calls only, pause, mute, conflict, silence, save")

    click("reset")
    choose("method", "share")
    for problem in ["wrong", "audio", "change", "cancel"]:
        click("record")
        click("picker")
        if problem == "audio":
            page.locator("#audio").uncheck()
        else:
            click(problem)
        if problem in ["audio", "wrong"]:
            click("share")
        expect(page.locator("#time")).to_have_count(0)
        if problem == "cancel":
            quiet()
            expect(page.locator(".explanation h3")).to_have_text("Setup cancelled")
        else:
            title("Nothing recorded")
            click("retry")
            title("Record this meeting?")
    print("PASS unrelated tab, disabled audio, stale source, cancelled sharing")

    for action in ["skip", "later"]:
        click("reset")
        choose("scenario", "switching")
        click(action)
        click("switch")
        quiet()
        expect(page.locator("#scope")).to_have_value("personal")
        click("switch")
        quiet()
        expect(page.locator("#scope")).to_have_value("work")
        if action == "later":
            click("advance")
            title("Record this meeting?")
            click("later")
            click("end")
            quiet()
            expect(page.locator('[data-action="advance"]')).to_have_count(0)
            click("switch")
            expect(page.locator("#scope")).to_have_value("personal")
            click("switch")
            quiet()
        click("next")
        title("Record this meeting?")
    print("PASS per-call skip and reminder during work-personal-work switches, end and next call")

    choose("method", "share")
    choose("scenario", "overlap")
    title("Which call?")
    click("choosePersonal")
    expect(page.locator(".popup")).to_contain_text("Edge")
    click("record")
    expect(page.locator(".popup")).to_contain_text("Edge")
    click("cancel")
    click("rules")
    choose("rule-work", "prepare")
    click("try-series")
    quiet()
    click("rules")
    choose("rule-series", "inherit")
    click("try-series")
    title("Call ready to connect")
    expect(page.locator("#time")).to_have_count(0)
    click("record")
    title("Share tab audio")
    click("cancel")
    choose("scope", "unknown")
    quiet()
    print("PASS explicit call choice, series precedence and inheritance, unknown account")

    click("reset")
    for src in ["zoom", "teams"]:
        click("src-" + src)
        title("Call audio unavailable")
        expect(page.locator('[data-action="record"]')).to_have_count(0)
        click("close")
        expect(page.locator(".explanation h3")).to_have_text("Ready when you are")
    click("src-room")
    title("Record the room?")
    click("skip")
    quiet()
    expect(page.locator(".explanation h3")).to_have_text("Ready when you are")
    click("next")
    click("record")
    title("Recording")
    click("details")
    expect(page.locator(".meter")).to_have_count(1)
    click("stop")
    title("Saved on this device")
    print("PASS unsupported providers, manual Room source only")

    click("reset")
    choose("scenario", "early")
    title("Recording stopped early")
    expect(page.locator('[data-action="play"]')).to_have_count(0)
    expect(page.locator('.popup [data-action="missing"]')).to_have_count(0)
    click("missing")
    title("Save not confirmed")
    click("library")
    title("Saved meetings")
    click("done")
    click("next")
    choose("scenario", "early")
    click("recovered")
    title("Saved part of the meeting")
    click("export")
    expect(page.locator(".popup")).to_contain_text("No WAV file was created")
    print("PASS partial versus unverified files")

    click("reset")
    start()
    for control in ['[data-action="src-meet"]', '[data-action="src-room"]', "#scope", "#scenario"]:
        expect(page.locator(control)).to_be_disabled()
    click("pause")
    click("rules")
    expect(page.locator(".in-progress")).to_contain_text("Paused")
    expect(page.locator('[data-action="try-work"]')).to_be_disabled()
    click("walk")
    title("Paused")
    click("pause")
    click("tests")
    expect(page.locator(".in-progress #time")).to_be_visible()
    click("stop")
    title("Saved on this device")
    expect(page.locator(".popup")).not_to_contain_text("00:00 · WAV")
    click("done")
    quiet()
    click("next")
    title("Record this meeting?")
    print("PASS controls remain available across views, sources locked, Done stays quiet")

    page.set_viewport_size({"width": 360, "height": 712})
    click("reset")
    choose("scenario", "login")
    click("join")
    expect(page.locator('[data-action="record"]')).to_be_in_viewport(ratio=1)
    start()
    click("second")
    expect(page.locator('[data-action="stop"]')).to_be_in_viewport(ratio=1)
    click("quiet")
    expect(page.locator('[data-action="stop"]')).to_be_in_viewport(ratio=1)
    click("interrupt")
    expect(page.locator('[data-action="recovered"]')).to_be_in_viewport(ratio=1)
    click("recovered")
    expect(page.locator('[data-action="done"]')).to_be_in_viewport(ratio=1)
    print("PASS 360x712 Record, Stop and recovery buttons fully in view")

    for width in [320, 375, 768, 1366]:
        page.set_viewport_size({"width": width, "height": 800})
        click("reset")
        fits()
        choose("scope", "series")
        click("manual")
        fits()
        click("rules")
        fits()
        click("tests")
        fits()
    print("PASS responsive checks at 320, 375, 768, 1366 px")


if __name__ == "__main__":
    from playwright.sync_api import sync_playwright

    parser = argparse.ArgumentParser()
    parser.add_argument("--local", action="store_true", help="Use the local preview.py server")
    args = parser.parse_args()
    url = ("http://127.0.0.1:4173/" if args.local else
           (Path(__file__).resolve().parents[2] / "docs/MEETINGS-UX.html").as_uri())
    with sync_playwright() as playwright:
        for channel in ["chrome", "msedge"]:
            browser = playwright.chromium.launch(channel=channel, headless=True, args=[
                "--disable-background-networking", "--disable-audio-output",
                "--deny-permission-prompts", "--disable-extensions",
            ])
            try:
                print(channel, browser.version)
                context = browser.new_context(offline=not args.local, service_workers="block", permissions=[])
                if args.local:
                    context.route("**/*", lambda r: r.continue_() if r.request.url == url else r.abort())
                page = context.new_page()
                errors = []
                page.on("pageerror", lambda error: errors.append(str(error)))
                page.on("request", lambda r: errors.append("unexpected request") if r.url != url else None)
                page.on("download", lambda _: errors.append("unexpected download"))
                page.goto(url, wait_until="networkidle")
                exercise(page)
                assert not errors, errors
                print("PASS no page errors, external requests or downloads")
            finally:
                browser.close()
