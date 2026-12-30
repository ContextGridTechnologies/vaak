// The browser's playback clock can slow down in a background window. Prefer
// captured frames so the recording stays on the shared tab's clock.
async function startTabAudio(context, track, workletURL, send, failed) {
  const open = () => new MediaStreamTrackProcessor({ track, maxBufferSize: 48 }).readable.getReader();
  let reader;
  if (typeof MediaStreamTrackProcessor === "function" && track.getSettings().sampleRate === 48000) {
    // Some Chromium versions implement video tracks only.
    try { reader = open(); } catch { /* Use the Web Audio path below. */ }
  }
  if (!reader) {
    await context.audioWorklet.addModule(workletURL);
    const source = context.createMediaStreamSource(new MediaStream([track]));
    const node = new AudioWorkletNode(context, "tab-audio", { channelCount: 1, channelCountMode: "explicit" });
    node.onprocessorerror = failed;
    node.port.onmessage = ({ data }) => send(data);
    source.connect(node).connect(context.destination);
    return { setEpoch: epoch => node.port.postMessage(epoch), disconnect: () => node.disconnect() };
  }

  async function read(input, epoch) {
    // Downmix and average each three 48 kHz samples. Carry the remainder across
    // frames, including Chromium's 2048-frame buffers, until a 40 ms packet is full.
    let plane = new Float32Array(0), right = new Float32Array(0);
    let count = 0, sum = 0, offset = 0, block, pcm;
    try {
      while (input === reader) {
        const { value: frame, done } = await input.read();
        if (done) {
          if (input === reader) failed();
          return;
        }
        try {
          if (input !== reader) return;
          if (!epoch) { send("ready"); return; }
          const { numberOfFrames: n, numberOfChannels: channels } = frame;
          if (frame.sampleRate !== 48000 || (channels !== 1 && channels !== 2)) throw new Error();
          if (plane.length < n) plane = new Float32Array(n);
          frame.copyTo(plane, { format: "f32-planar", planeIndex: 0 });
          if (channels === 2) {
            if (right.length < n) right = new Float32Array(n);
            frame.copyTo(right, { format: "f32-planar", planeIndex: 1 });
          }
          for (let i = 0; i < n; i++) {
            sum += channels === 2 ? (plane[i] + right[i]) / 2 : plane[i];
            if (++count !== 3) continue;
            if (!offset) {
              block = new ArrayBuffer(1284);
              new DataView(block).setUint32(0, epoch, true);
              pcm = new Int16Array(block, 4);
            }
            pcm[offset++] = Math.max(-32768, Math.min(32767, Math.round(sum * 32768 / 3)));
            count = sum = 0;
            if (offset === 640) {
              send(block);
              offset = 0;
            }
          }
        } finally { frame.close(); }
      }
    } catch {
      if (input === reader) failed();
    }
  }

  function disconnect() {
    const old = reader;
    reader = null;
    old?.cancel().catch(() => {});
  }
  function setEpoch(epoch) {
    // A new reader discards both queued input and any partly filled packet.
    disconnect();
    if (!epoch) return;
    try { reader = open(); } catch { failed(); return; }
    void read(reader, epoch);
  }
  void read(reader, 0);
  return { setEpoch, disconnect };
}
