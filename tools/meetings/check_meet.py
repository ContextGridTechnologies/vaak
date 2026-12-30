"""Playwright side of the ignored meet_tab_end_to_end Rust test. Only synthetic local tabs."""
import os
import re
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


def check_helper_states(context, host, html, peer):
    """Replay the same page with local socket events after the native recording has finished."""
    for event, title in (("cancel", "Connection cancelled"), ("timeout", "Connection timed out"),
                         ("rejected", "Could not confirm a Google Meet call"), ("ended", "Call no longer detected"),
                         ("gaps", "Recording saved")):
        page = context.new_page()
        sockets = []
        page.route(host, lambda route: route.fulfill(content_type="text/html", body=html))
        page.route_web_socket("**/audio/*", lambda ws: sockets.append(ws))
        page.goto(host + "#" + "0" * 32)
        choose = page.get_by_role("button", name="Choose Meet tab")
        expect(choose).to_be_enabled()
        socket, = sockets
        if event == "cancel":
            page.get_by_role("button", name="Cancel").click()
        else:
            if event == "timeout":
                # The picker can still resolve after the desktop deadline.
                page.evaluate("""() => {
                  navigator.mediaDevices.getDisplayMedia = () => new Promise(r => window.shareLate = r);
                }""")
                choose.click()
            elif event == "gaps":
                # Verify the fallback can carry real tab samples without the audio track processor.
                page.evaluate("window.MediaStreamTrackProcessor = undefined")
                socket.on_message(lambda data: socket.send("1 recording") if data == "ready" else None)
                choose.click()
                page.get_by_text("Sound detected in the shared tab").wait_for()
            elif event == "ended":
                peer.evaluate("player.pause()")
                socket.on_message(lambda data: socket.send("1 recording") if data == "ready" else None)
                choose.click()
                page.get_by_text("Waiting for sound", exact=False).wait_for()
                page.get_by_text("No sound from the shared tab yet", exact=False).wait_for(timeout=9000)
                peer.evaluate("player.play()")
                page.get_by_text("Sound detected in the shared tab").wait_for()
            socket.send(event)
        page.get_by_role("heading", name=title).wait_for()
        if event == "timeout":
            page.evaluate("""() => {
              window.late = document.createElement("canvas").captureStream();
              shareLate(late);
            }""")
            page.wait_for_function("late.getTracks().every(t => t.readyState === 'ended')")
        if event == "gaps":
            page.get_by_text("Some tab audio is missing.", exact=False).wait_for()
        elif event != "ended":
            page.get_by_text("No recording was made.", exact=False).wait_for()
        expect(choose).to_be_hidden()
        page.close()
    print("Verified cancel, timeout with late sharing, rejection, silence, recovery, call loss, Web Audio fallback and saved gap warning")


def run(url, soak=False, desktop_stop=False):
    if not re.fullmatch(r"http://127\.0\.0\.1:\d{1,5}/#[0-9a-f]{32}", url):
        raise ValueError("Launch this check through the Rust test.")
    host = url.split("#")[0]
    channel = os.environ.get("VAAK_MEET_TEST_BROWSER", "chrome")
    # Lab coverage only. Passing this test does not enable detection or recording in Vaak.
    if channel in ("chrome", "msedge"):
        launcher = {"channel": channel}
    elif sys.platform == "win32" and channel in ("brave", "browseros", "comet"):
        local = Path(os.environ["LOCALAPPDATA"])
        path = {
            "brave": Path(os.environ["ProgramFiles"]) / "BraveSoftware/Brave-Browser/Application/brave.exe",
            "browseros": local / "BrowserOS/BrowserOS/Application/chrome.exe",
            "comet": local / "Perplexity/Comet/Application/comet.exe",
        }[channel]
        if not path.is_absolute() or not path.is_file():
            raise ValueError(f"{channel} is not installed in the standard location")
        launcher = {"executable_path": str(path)}
    else:
        raise ValueError("Unknown test browser")
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            headless=True, **launcher,
            # Muting Chromium itself zeros the tab stream. Keep physical output disabled instead.
            ignore_default_args=["--mute-audio", "--disable-background-timer-throttling",
                                 "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"],
            args=["--disable-audio-output", "--auto-select-tab-capture-source-by-title=VaakSyntheticPeer799",
                  "--disable-background-networking", "--disable-sync", "--no-first-run",
                  "--autoplay-policy=no-user-gesture-required"],
        )
        try:
            context = browser.new_context()
            context.set_default_timeout(6000)

            def serve(route):
                target = route.request.url
                if target == host:
                    route.continue_()
                elif target in (host + "peer", host + "unrelated"):
                    title = "VaakSyntheticPeer799" if target.endswith("peer") else "Other tab"
                    route.fulfill(content_type="text/html", body="<title>" + title + "</title>")
                else:
                    route.abort()

            context.route("**/*", serve)
            peer = context.new_page()
            peer.goto(host + "peer")
            if channel == "comet":
                # A fresh Comet profile reloads the first loopback document once.
                peer.wait_for_timeout(2400)
                expect(peer).to_have_title("VaakSyntheticPeer799")
            peer.evaluate("""async () => {
              const c = window.ctx = new AudioContext();
              const input = c.createMediaStreamDestination();
              const tone = c.createOscillator(), gain = c.createGain();
              tone.frequency.value = 800;
              gain.gain.value = .08;
              tone.connect(gain).connect(input);
              tone.start();
              const a = window.sender = new RTCPeerConnection({iceServers: []});
              const b = window.receiver = new RTCPeerConnection({iceServers: []});
              a.onicecandidate = e => e.candidate && b.addIceCandidate(e.candidate);
              b.onicecandidate = e => e.candidate && a.addIceCandidate(e.candidate);
              b.ontrack = e => {
                const player = window.player = new Audio();
                player.srcObject = new MediaStream([e.track]);
                player.play();
              };
              a.addTrack(input.stream.getAudioTracks()[0]);
              await a.setLocalDescription(await a.createOffer());
              await b.setRemoteDescription(a.localDescription);
              await b.setLocalDescription(await b.createAnswer());
              await a.setRemoteDescription(b.localDescription);
            }""")
            peer.wait_for_function("window.player && player.currentTime > 0.1")
            other = context.new_page()
            other.goto(host + "unrelated")
            other.evaluate("""() => {
              const c = window.ctx = new AudioContext();
              const tone = c.createOscillator(), gain = c.createGain();
              tone.frequency.value = 1400;
              gain.gain.value = .08;
              tone.connect(gain).connect(c.destination);
              tone.start();
            }""")
            other.wait_for_function("ctx.currentTime > 0.1 && ctx.state === 'running'")
            helper = context.new_page()
            errors = []
            context.on("weberror", lambda error: errors.append(error.error.name))
            html = helper.goto(url, wait_until="networkidle").text()
            choose = helper.get_by_role("button", name="Choose Meet tab")
            # Invalid shares must release all tracks and allow another picker attempt.
            for case in ("window", "missing-audio", "wrong-origin"):
                helper.evaluate("""test => {
                  const devices = navigator.mediaDevices;
                  const stream = document.createElement("canvas").captureStream();
                  const video = window.probe = stream.getVideoTracks()[0];
                  video.getSettings = () => ({displaySurface:test === "window" ? "window" : "browser"});
                  if (test === "wrong-origin") video.getCaptureHandle = () => ({origin:"https://example.org"});
                  if (test !== "missing-audio") {
                    window.unwanted ??= new AudioContext();
                    stream.addTrack(unwanted.createMediaStreamDestination().stream.getAudioTracks()[0]);
                  }
                  window.invalid = stream;
                  devices.getDisplayMedia = async options => {
                    if (options.surfaceSwitching !== "exclude") throw new Error();
                    if (window.CaptureController?.prototype.setFocusBehavior) {
                      if (!options.controller || options.controller === window.lastController) throw new Error();
                      window.lastController = options.controller;
                    }
                    return stream;
                  };
                }""", case)
                choose.click()
                expected = "outside Google Meet" if case == "wrong-origin" else "Windows and screens cannot be used."
                helper.get_by_text(expected, exact=False).wait_for()
                assert helper.evaluate("invalid.getTracks().every(t=>t.readyState==='ended')")
                expect(choose).to_be_enabled()
                helper.evaluate("delete navigator.mediaDevices.getDisplayMedia")
            helper.evaluate("unwanted.close()")
            print("Rejected window, missing audio and non-Meet origin. Testing real tab capture", channel, browser.version)
            # The native test pauses for only 300 ms. Polling a background tab can miss it.
            helper.evaluate("""() => {
              const status = document.querySelector('[role="status"]');
              new MutationObserver(() => {
                const flags = document.body.dataset;
                if (status.querySelector('h1').textContent === 'Recording paused') flags.paused = 'yes';
                if (status.querySelector('#live').textContent.includes('Vaak mic muted')) {
                  flags[flags.paused ? 'resumedMuted' : 'muted'] = 'yes';
                }
              }).observe(status, {childList:true, subtree:true});
            }""")
            # Delay just the first 33 audio packets on this loopback fixture.
            # The native test mic and the tab both keep producing during the gap.
            gap = not soak and os.environ.get("VAAK_MEET_TEST_DELIVERY_GAP") == "1"
            if gap:
                helper.evaluate("""() => {
                  const send = WebSocket.prototype.send;
                  const pending = [];
                  WebSocket.prototype.send = function(data) {
                    if (!(data instanceof ArrayBuffer)) return send.call(this, data);
                    pending.push(data);
                    if (pending.length === 33) {
                      WebSocket.prototype.send = send;
                      for (const packet of pending) send.call(this, packet);
                      document.body.dataset.released = String(pending.length);
                    }
                  };
                }""")
            choose.click()
            helper.get_by_role("heading", name="Recording shared tab").wait_for()
            helper.get_by_text("Sound detected in the shared tab").wait_for()
            if gap:
                helper.locator('body[data-released="33"]').wait_for()
                print("Released 33 queued 40 ms tab packets while the native mic ran")
            peer.bring_to_front()
            if soak:
                # The recorder owns the duration limit. Keep both local sources running
                # until the Rust worker closes the socket. Do not use a personal profile.
                # A failed native run closes the socket. Leave the test profile
                # immediately even when the success heading will never arrive.
                helper.get_by_role("heading", name="Recording shared tab", exact=True).wait_for(
                    state="hidden", timeout=7_500_000
                )
                expect(helper.get_by_role("heading", level=1)).to_have_text("Recording saved")
                assert peer.evaluate("receiver.connectionState === 'connected' && !player.paused")
                assert other.evaluate("ctx.state === 'running'")
                assert not errors, errors
                print("Source and unrelated tab remained active through native stop")
                return
            helper.locator("body[data-muted][data-paused][data-resumed-muted]").wait_for()
            expect(helper.locator("#live")).to_contain_text("Muting in Meet does not mute Vaak.")
            helper.wait_for_timeout(1400)
            assert peer.evaluate("receiver.connectionState === 'connected' && !player.paused")
            assert other.evaluate("ctx.state === 'running'")
            if not desktop_stop:
                helper.bring_to_front()
                helper.get_by_role("button", name="Stop and save").click()
            expect(helper.get_by_role("heading", level=1)).to_have_text("Recording saved")
            check_helper_states(context, host, html, peer)
            assert not errors, errors
        finally:
            browser.close()


if __name__ == "__main__":
    run(sys.stdin.readline().strip(), "--soak" in sys.argv, "--desktop-stop" in sys.argv)
