// connection.js is generated per PC by the desktop setup button. It contains
// a private pairing key, never a meeting URL, participant or account.
let current;
const bytes = value => new TextEncoder().encode(value);
const badge = (text, title, active = false) =>
  chrome.runtime.sendMessage({ type: "badge", text, title, active }).catch(() => {});

function releaseAudio(s) {
  clearTimeout(s.startTimer);
  clearInterval(s.watch);
  s.frames.length = 0;
  s.epoch = 0;
  s.stream?.getTracks().forEach(t => t.stop());
  s.context?.close().catch(() => {});
  s.context = s.stream = null;
}

function stop(s, error = "", saved = false) {
  if (current !== s) return;
  current = null;
  releaseAudio(s);
  if (!s.saving && !saved && s.socket.readyState === WebSocket.OPEN) s.socket.send(error ? "lost" : "stop");
  s.socket.close();
  void badge(error ? "!" : saved ? "✓" : "", error || (saved ? "Saved in Vaak · Click to record a new meeting" : ""));
}

function requestSave(s) {
  if (!s.started) return stop(s);
  if (s.saving) return;
  s.saving = true;
  releaseAudio(s);
  void badge("…", "Saving in Vaak");
  if (s.socket.readyState === WebSocket.OPEN) s.socket.send("stop");
  s.startTimer = setTimeout(() => stop(s, "Save not confirmed. Check Saved meetings."), 8000);
}

async function isSameCall(s) {
  const ok = await chrome.runtime.sendMessage({ type: "verify", ...s.call });
  return current === s && ok === true;
}

// Hold each group of samples until the original top-level document confirms
// the call again. Never release the tail after navigation or a stalled check.
async function flush(s) {
  if (current !== s) return;
  if (performance.now() - s.lastCheck > 2400 || s.socket.bufferedAmount > 32000) {
    return stop(s, "Audio checks stalled. Check Saved meetings.");
  }
  if (s.checking) return;
  s.checking = true;
  const pending = s.frames.splice(0);
  try {
    const same = await isSameCall(s);
    if (s.saving) return;
    if (!same || performance.now() - s.lastCheck > 2400) throw new Error();
    s.lastCheck = performance.now();
    for (const frame of pending) {
      if (s.epoch && new DataView(frame).getUint32(0, true) === s.epoch) s.socket.send(frame);
    }
  } catch {
    stop(s, "The selected call changed or ended. Check Saved meetings.");
  } finally {
    s.checking = false;
  }
}

async function openAudio(s, msg, challenge) {
  const [nonce, signature] = challenge.split(" ");
  if (!/^[a-f0-9]{32}$/.test(nonce)) throw new Error();
  const key = await crypto.subtle.importKey("raw", bytes(VAAK.key),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  const pair = s.nonce + " " + nonce;
  const tag = Uint8Array.from(atob(signature), c => c.charCodeAt(0));
  if (!await crypto.subtle.verify("HMAC", key, tag, bytes("desktop " + pair))) throw new Error();
  if (!await isSameCall(s)) throw new Error();
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: msg.streamId } },
    video: false,
  });
  if (current !== s) { stream.getTracks().forEach(t => t.stop()); return; }
  s.stream = stream;
  const [audio] = stream.getAudioTracks();
  if (!audio || audio.readyState !== "live") throw new Error();
  audio.onended = () => stop(s, "Tab audio ended. Check Saved meetings.");
  const ctx = s.context = new AudioContext({ sampleRate: 16000 });
  const source = ctx.createMediaStreamSource(stream);
  // tabCapture suppresses normal playback. Restore it even during Pause.
  source.connect(ctx.destination);
  await ctx.audioWorklet.addModule("pcm.js");
  await ctx.resume();
  if (ctx.state !== "running" || ctx.sampleRate !== 16000 || !await isSameCall(s)) throw new Error();
  const processor = s.processor = new AudioWorkletNode(ctx, "tab-audio", {
    channelCount: 1, channelCountMode: "explicit",
  });
  processor.onprocessorerror = () => stop(s, "Audio processing stopped. Check Saved meetings.");
  processor.port.onmessage = ({ data }) => {
    if (current !== s || !s.epoch || new DataView(data).getUint32(0, true) !== s.epoch) return;
    if (s.frames.length >= 60) return stop(s, "Audio checks stalled. Check Saved meetings.");
    s.frames.push(data);
  };
  source.connect(processor).connect(ctx.destination);
  const proof = await crypto.subtle.sign("HMAC", key, bytes("record " + msg.browser + " " + pair));
  if (current !== s) return;
  s.lastCheck = performance.now();
  s.watch = setInterval(() => void flush(s), 200);
  s.socket.send(msg.browser + " " + btoa(String.fromCharCode(...new Uint8Array(proof))));
}

function start(msg) {
  const socket = new WebSocket("ws://127.0.0.1:" + VAAK.port + "/meet");
  const s = current = { socket, call: msg.call, nonce: crypto.randomUUID(), frames: [], epoch: 0 };
  const unavailable = "Open Vaak and check Meetings → One-click setup.";
  s.startTimer = setTimeout(() => stop(s, unavailable), 12000);
  socket.onopen = () => socket.send(s.nonce);
  socket.onclose = () => stop(s, s.started ? "Connection ended. Check Saved meetings." : unavailable);
  socket.onmessage = ({ data }) => {
    if (current !== s) return;
    if (!s.challenge) {
      s.challenge = true;
      void openAudio(s, msg, data).catch(() => stop(s, "Could not verify the call or the local recorder."));
      return;
    }
    if (data === "saved") return stop(s, "", true);
    if (data === "gaps") return stop(s, "Saved with gaps in tab audio. Check Saved meetings.", true);
    if (data === "quiet") return stop(s, "Saved without detected Meet sound. Check Saved meetings.");
    if (data === "busy") return stop(s, "Finish the active recording or dictation first.");
    if (s.saving && data !== "ended") return;
    if (!s.processor || !/^[1-9]\d* (recording|muted|paused)$/.test(data)) {
      return stop(s, "Recording interrupted. Check Meetings in Vaak.");
    }
    clearTimeout(s.startTimer);
    s.started = true;
    const [epoch, phase] = data.split(" ");
    s.epoch = phase === "paused" ? 0 : Number(epoch);
    s.frames.length = 0;
    s.processor.port.postMessage(s.epoch);
    void badge(s.epoch ? "REC" : "II", "Stop and save in Vaak", true);
  };
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  if (msg.type === "stop") {
    const busy = !!current;
    if (current) requestSave(current);
    reply(busy);
  } else if (msg.type === "start") {
    if (current) return reply(false);
    start(msg);
    reply(true);
  }
});
