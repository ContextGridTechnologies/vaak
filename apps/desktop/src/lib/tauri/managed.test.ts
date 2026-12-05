import { describe, expect, it, vi } from "vitest";
import { managedCaptureAudio, recoverManagedTranscript } from "./managed";

describe("managed dictation", () => {
  it("sends one complete processed WAV instead of speech segments", () => {
    const wav = new Blob(["full capture"], {type:"audio/wav"});
    expect(managedCaptureAudio({processedAudio:wav, transcriptionSegments:[new Blob(["one"]),new Blob(["two"])]})).toBe(wav);
    expect(() => managedCaptureAudio(null)).toThrow("processed WAV");
  });
  it("reuses retained transcript without charging and polls the persisted ID after restart", async () => {
    const poll = vi.fn(async (id: string) => ({text:"recovered",requestId:id}));
    expect(await recoverManagedTranscript({sessionId:"same-id",transcript:{rawText:"saved"}},poll)).toEqual({text:"saved",providerId:"vaak",model:"managed-v1"});
    expect(poll).not.toHaveBeenCalled();
    expect(await recoverManagedTranscript({sessionId:"same-id",transcript:{rawText:""}},poll)).toEqual({text:"recovered",requestId:"same-id"});
    expect(poll).toHaveBeenCalledWith("same-id");
    await recoverManagedTranscript({sessionId:"old-id",managedRequestId:"new-id",transcript:{rawText:""}},poll);
    expect(poll).toHaveBeenLastCalledWith("new-id");
  });
});
