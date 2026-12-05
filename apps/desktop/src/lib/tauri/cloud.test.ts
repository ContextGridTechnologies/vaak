import { expect, it, vi } from "vitest";

import { createManagedLiveUpload } from "./cloud";
import { invokeTauri } from "./runtime";

vi.mock("./runtime", () => ({ invokeTauri: vi.fn() }));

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
    upload.send(new Uint8Array(2));
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("cloud_live", argsFor("audio")));
    await upload.cancel();
    expect(invoke).toHaveBeenCalledWith("cloud_live", argsFor("cancel"));
    expect(invoke).not.toHaveBeenCalledWith("cloud_live", argsFor("finish"));
  } finally {
    unblock();
  }
});
