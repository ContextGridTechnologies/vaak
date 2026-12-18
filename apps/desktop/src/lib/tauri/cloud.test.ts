import { expect, it, vi } from "vitest";

import { createManagedLiveUpload } from "./cloud";
import { invokeTauri } from "./runtime";

vi.mock("./runtime", () => ({ invokeTauri: vi.fn() }));

it("records one desktop finish and preserves provider timings on repeated reads", async () => {
  const invoke = vi.mocked(invokeTauri);
  const event = { eventType: "provider_response_wait", providerId: "vaak", providerMode: "streaming" };
  invoke.mockImplementation(async (_command, args) =>
    (args?.input as { action: string }).action === "finish"
      ? { text: "test", providerEvents: [event] }
      : undefined,
  );
  const upload = createManagedLiveUpload();
  upload.send(new Uint8Array(3200));
  const first = upload.finish();
  expect(upload.finish()).toBe(first);
  expect((await first).providerEvents).toEqual([
    event,
    expect.objectContaining({ eventType: "desktop_audio_queue_drain", frameCount: 1, bytesSent: 3200 }),
    expect.objectContaining({
      eventType: "desktop_finish_wait",
      durationMs: expect.any(Number),
    }),
  ]);
  expect(invoke.mock.calls.filter(([, args]) =>
    (args?.input as { action: string }).action === "finish",
  )).toHaveLength(1);
  invoke.mockClear();
});

it("cancels a native upload without waiting for a blocked audio send", async () => {
  const invoke = vi.mocked(invokeTauri);
  let unblock = () => {};
  const blocked = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  invoke.mockImplementation(async (_command, args) => {
    if ((args?.input as { action: string }).action === "audio") await blocked;
    return undefined as never;
  });
  const upload = createManagedLiveUpload();
  const argsFor = (action: string) => ({
    requestId: upload.requestId,
    input: expect.objectContaining({ action }),
  });
  try {
    upload.send(new Uint8Array(3202));
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("cloud_live", argsFor("audio")));
    await upload.cancel();
    expect(invoke).toHaveBeenCalledWith("cloud_live", argsFor("cancel"));
    expect(invoke).not.toHaveBeenCalledWith("cloud_live", argsFor("finish"));
    expect(invoke.mock.calls.filter(([, args]) =>
      (args?.input as { action: string }).action === "audio",
    )).toHaveLength(1);
  } finally {
    unblock();
  }
});

it("batches worklet chunks without losing or duplicating the final samples", async () => {
  const frames: number[][] = [];
  vi.mocked(invokeTauri).mockImplementation(async (_command, args) => {
    const input = args?.input as { action: string; bytes: number[] };
    if (input.action === "audio") frames.push(input.bytes);
    return { text: "done" };
  });
  const upload = createManagedLiveUpload();
  const pcm = Uint8Array.from({ length: 320040 }, (_, index) => index % 251);
  for (let offset = 0; offset < pcm.length; offset += 84) {
    upload.send(pcm.subarray(offset, offset + 84));
  }
  await upload.finish();
  expect(frames).toHaveLength(101);
  expect(frames[frames.length - 1]).toHaveLength(40);
  expect(Buffer.from(frames.flat()).equals(Buffer.from(pcm))).toBe(true);
});
