// Desktop expects 40 ms mono PCM16 blocks, prefixed by the current control epoch.
class TabAudio extends AudioWorkletProcessor {
  constructor() {
    super();
    this.epoch = 0;
    this.port.onmessage = ({ data }) => { this.epoch = data; this.offset = 0; };
  }
  process(inputs) {
    if (!this.epoch) return true;
    const samples = inputs[0][0];
    if (!samples) return true;
    for (const sample of samples) {
      if (!this.offset) {
        this.block = new ArrayBuffer(1284);
        new DataView(this.block).setUint32(0, this.epoch, true);
        this.pcm = new Int16Array(this.block, 4);
      }
      this.pcm[this.offset++] = Math.max(-32768, Math.min(32767, Math.round(sample * 32768)));
      if (this.offset === 640) {
        this.port.postMessage(this.block, [this.block]);
        this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor("tab-audio", TabAudio);
