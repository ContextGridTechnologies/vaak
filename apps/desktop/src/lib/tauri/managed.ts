import type { TranscriptResult } from "./providers";

export function managedCaptureAudio(analysis:{processedAudio:Blob | null;transcriptionSegments:Blob[]} | null): Blob {
  const audio = analysis?.processedAudio;
  if (!audio || audio.type !== "audio/wav") throw new Error("Managed dictation requires a processed WAV. Recording was preserved; try recording again.");
  return audio;
}

// A retry must never create another paid request. sessionId is saved in SQLite before dispatch.
export async function recoverManagedTranscript<T>(record:{sessionId:string;managedRequestId?:string|null;transcript:{rawText:string}},poll:(requestId:string)=>Promise<T>): Promise<T | Pick<TranscriptResult,"text"|"providerId"|"model">> {
  if (record.transcript.rawText.trim()) return {text:record.transcript.rawText,providerId:"vaak",model:"managed-v1"};
  return poll(record.managedRequestId ?? record.sessionId);
}
