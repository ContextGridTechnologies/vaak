"""Exercise only an offline disposable browser, synthetic tab and a temporary local stub receiver."""
import base64
import hmac
import json
import math
import os
import secrets
import shutil
import struct
import sys
import tempfile
import threading
import time
import uuid
from pathlib import Path
from playwright.sync_api import sync_playwright
from websockets.sync.server import serve

EDGE = os.environ.get("VAAK_MEET_TEST_BROWSER") == "msedge"
KEY=secrets.token_hex(32)
ROOT=Path(__file__).resolve().parents[2]
done=threading.Event()
outcome=[]
def tag(s):
    return base64.b64encode(hmac.digest(KEY.encode(),s.encode(),"sha256")).decode()

def receive(ws):
    assert ws.request.path=="/meet" and ws.request.headers["origin"].startswith("chrome-extension://")
    nonce=ws.recv(4)
    pair=nonce+" "+uuid.uuid4().hex
    ws.send(pair.split()[1]+" "+tag("desktop "+pair))
    browser = "edge" if EDGE else "chrome"
    assert hmac.compare_digest(ws.recv(6),browser+" "+tag("record "+browser+" "+pair))
    print("Authorized private pairing",flush=True)
    ws.send("1 recording")
    data=[]
    while len(data)<32000:
        packet=ws.recv(5)
        assert len(packet)==1284 and packet[:4]==b"\x01\0\0\0",str(packet)[:15]
        data.extend(struct.unpack("<640h",packet[4:]))
    def measure(hz):
        phase=2*math.pi*hz/16000
        return 2*abs(sum(n*complex(math.cos(phase*i),math.sin(phase*i)) for i,n in enumerate(data)))/len(data)
    peer,other=measure(800),measure(1400)
    print("synthetic Meet",round(peer,2),"unrelated tab",round(other,2),flush=True)
    assert peer>200 and other<20
    ws.send("2 paused")
    time.sleep(.65)
    ws.send("3 muted")
    for _ in range(24):
        packet=ws.recv(5)
        if packet[:4]==b"\x03\0\0\0":break
    else:raise AssertionError("No audio after Resume muted")
    ws.send("4 recording")
    outcome.append(True)
    done.set()
    while True:
        msg=ws.recv(8)
        if not isinstance(msg,bytes):
            assert msg=="lost",msg
            print("Stopped at document change",flush=True)
            outcome.append(True)
            return

def main():
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as p, serve(receive,"127.0.0.1",0) as server:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        port=server.socket.getsockname()[1]
        ext=Path(tmp)/"extension"
        shutil.copytree(ROOT/"apps/meetings-extension",ext)
        shutil.copyfile(ROOT/"apps/desktop/src-tauri/icons/32x32.png",ext/"vaak.png")
        native = sys.argv[1:] == ["--native"]
        config = json.loads(sys.stdin.readline()) if native else dict(port=port,key=KEY)
        (ext/"connection.js").write_text("const VAAK = "+json.dumps(config)+";")
        manifest=json.loads((ext/"manifest.json").read_text())
        manifest["commands"]={"_execute_action":{"suggested_key":{"default":"Ctrl+Shift+9"}}}
        (ext/"manifest.json").write_text(json.dumps(manifest))
        ctx=p.chromium.launch_persistent_context(str(Path(tmp)/'profile'),headless=EDGE,channel="msedge" if EDGE else "chromium",args=[
            '--disable-extensions-except='+str(ext),'--load-extension='+str(ext),'--disable-background-networking',
            '--disable-sync','--disable-audio-output','--deny-permission-prompts','--no-first-run',
            '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--disable-quic',
            '--autoplay-policy=no-user-gesture-required'],ignore_default_args=['--mute-audio'])
        try:
            worker=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker",timeout=12000)
            ctx.on("console",lambda m: print("Browser:",m.text[:180],flush=True) if m.type=="error" else None)
            page=ctx.pages[0]
            def response(r):
                if r.request.url=="https://meet.google.com/abc-defg-hij":
                    r.fulfill(body='<title>Vaak offline extension test</title><h2>Vaak offline extension test</h2><p>Disposable tab. No microphone, camera, real meeting or files.</p><button aria-label="Leave call">Leave call</button>',content_type="text/html")
                elif r.request.url=="https://fixture.invalid/":
                    r.fulfill(body="<title>Unrelated local test tab</title>",content_type="text/html")
                else:r.abort()
            ctx.route("**/*",response)
            other=ctx.new_page()
            for tab,url,hz in [(other,"https://fixture.invalid/",1400),(page,"https://meet.google.com/abc-defg-hij",800)]:
                tab.goto(url)
                tab.bring_to_front()
                tab.evaluate("""hz=>{
                    const c=window.fixtureContext=new AudioContext(), osc=c.createOscillator(), gain=c.createGain();
                    osc.frequency.value=hz;gain.gain.value=.1;osc.connect(gain).connect(c.destination);osc.start()
                }""",hz)
                tab.wait_for_function("fixtureContext.currentTime>0.1")
            print("READY",ctx.browser.version,worker.evaluate("chrome.commands.getAll()"),flush=True)
            if EDGE:
                # Trigger the real action in the disposable profile, without desktop focus or key injection.
                client = ctx.browser.new_browser_cdp_session()
                tabs = client.send("Target.getTargets", {"filter": [{"type": "tab"}]})["targetInfos"]
                target, = [t["targetId"] for t in tabs if t["url"] == page.url]
                client.send("Extensions.triggerAction", {"id": worker.url.split("/")[2], "targetId": target})
            previous=None
            started=False
            for i in range(140):
                if done.is_set():break
                state=worker.evaluate("chrome.action.getTitle({})")
                if state!=previous:
                    print(state,flush=True)
                    previous=state
                if state=="Stop and save in Vaak" and not started:
                    started=True
                    other.bring_to_front()
                if started and native and state.startswith("Saved in Vaak"):
                    print("Native save acknowledged, original tab still selected for capture",flush=True)
                    return
                page.wait_for_timeout(500)
            assert done.is_set(), "No toolbar capture." if EDGE else "Use Ctrl+Shift+9 once on the offline fixture."
            page.goto("https://fixture.invalid/")
            for _ in range(40):
                if len(outcome)==2:break
                page.wait_for_timeout(150)
            assert outcome==[True,True],outcome
            print("PASS one click, isolated tab, pause, resume, navigation stop")
        finally:
            ctx.close()

if __name__=="__main__":
    main()
