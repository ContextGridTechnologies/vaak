import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";

it("keeps the tab clock across uneven stereo frames and discards partial audio on pause", async () => {
  let input: ReadableStreamDefaultController;
  class MediaStreamTrackProcessor {
    readable = new ReadableStream({ start(controller) { input = controller; } });
  }
  const script = readFileSync("../meetings-extension/tab-audio.js", "utf8");
  const start = runInNewContext(script + "\nstartTabAudio", { MediaStreamTrackProcessor });
  const send = vi.fn(), failed = vi.fn(), close = vi.fn();
  const track = { getSettings: () => ({ sampleRate: 48000 }) };
  const capture = await start(null, track, "", send, failed);
  const feed = (frames: number, amplitude: number) => new Promise<void>(resolve => {
    input.enqueue({
      numberOfFrames: frames, numberOfChannels: 2, sampleRate: 48000,
      close() { close(); resolve(); },
      copyTo: (out: Float32Array, { planeIndex }: { planeIndex: number }) =>
        out.fill(planeIndex === 0 ? amplitude : 0),
    });
  });

  await feed(2048, 1);
  expect(send).toHaveBeenCalledWith("ready");
  capture.setEpoch(1);
  for (let i = 0; i < 15; i++) await feed(2048, 1);
  // 15 × 2048 input frames equal 16 whole 40 ms packets at 16 kHz.
  expect(send).toHaveBeenCalledTimes(17);
  await feed(1919, 1);
  capture.setEpoch(0);
  capture.setEpoch(3);
  await feed(1920, -1);
  const block = send.mock.lastCall?.[0];
  expect(new DataView(block).getUint32(0, true)).toBe(3);
  expect(new Int16Array(block, 4)).toEqual(new Int16Array(640).fill(-16384));
  expect(close).toHaveBeenCalledTimes(18);
  capture.disconnect();
  expect(failed).not.toHaveBeenCalled();
});
