// One instance per webview. A meeting begins only after both views release Voice.
let reserved = false;
let opening = 0;
const tracks = new Set<MediaStreamTrack>();

function forgetEnded() {
  for (const track of tracks) {
    if (track.readyState === "ended") tracks.delete(track);
  }
}

export function reserveMeetingMic() {
  forgetEnded();
  if (opening || tracks.size) return false;
  reserved = true;
  return true;
}

export function releaseMeetingMic() {
  reserved = false;
}

export async function openVoiceMicrophone(constraints: MediaStreamConstraints) {
  if (reserved) throw new Error("Stop the meeting recording before using Voice.");
  forgetEnded();
  opening++;
  try {
    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    for (const track of stream.getTracks()) tracks.add(track);
    return stream;
  } finally {
    opening--;
  }
}
