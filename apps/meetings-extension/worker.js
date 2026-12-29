// Only a toolbar invocation grants access to the selected tab. No host permissions.
const idle = "Record this Google Meet + mic · Click to confirm permission";
let starting = false;
async function badge(text, title, active = false) {
  await chrome.action.setBadgeBackgroundColor({ color: active ? "#bf321e" : "#374557" });
  await chrome.action.setBadgeText({ text });
  await chrome.action.setTitle({ title });
}

// Runs in Chrome's isolated world. Return only a boolean. The document ID stays
// inside the extension. A navigation, replacement meeting or hangup stops audio.
function joined(path) {
  if (location.origin !== "https://meet.google.com" || location.pathname !== path) return false;
  const leave = ["Leave call", "कॉल छोड़ें", "कॉल छोड़ें"];
  const buttons = [...document.querySelectorAll("button[aria-label],[role=button][aria-label]")];
  return buttons.filter(b => leave.includes(b.getAttribute("aria-label")) && b.isConnected &&
    !b.disabled && b.getAttribute("aria-disabled") !== "true").length === 1;
}
async function check({ tabId, path, documentId }) {
  const [result] = await chrome.scripting.executeScript({
    target: { tabId, ...(documentId ? { documentIds: [documentId] } : {}) },
    func: joined, args: [path],
  });
  if (!result?.result || result.frameId !== 0 || !result.documentId) return null;
  return result.documentId;
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.url !== chrome.runtime.getURL("capture.html")) return;
  if (msg.type === "verify") {
    check(msg).then(id => reply(!!id && id === msg.documentId), () => reply(false));
    return true;
  }
  if (msg.type === "badge") void badge(msg.text, msg.title || idle, msg.active);
});

chrome.action.onClicked.addListener(async tab => {
  if (starting) return;
  starting = true;
  try {
    if (await chrome.offscreen.hasDocument()) {
      if (await chrome.runtime.sendMessage({ type: "stop" })) return;
    }
    if (!tab.id || tab.incognito || !/^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}(?:[?#]|$)/.test(tab.url || "")) {
      return await badge("Join", "Join a Google Meet first, then click Vaak.");
    }
    const call = { tabId: tab.id, path: new URL(tab.url).pathname };
    call.documentId = await check(call);
    if (!call.documentId) return await badge("Join", "Wait for the call to start, then click Vaak.");
    await badge("…", "Connecting to Vaak on this PC");
    if (!await chrome.offscreen.hasDocument()) {
      await chrome.offscreen.createDocument({
        url: "capture.html", reasons: ["USER_MEDIA"],
        justification: "Keep Meet audible and send only the chosen tab's audio to the local Vaak recorder."
      });
    }
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
    const browser = navigator.userAgent.includes("Edg/") ? "edge" : "chrome";
    if (!await chrome.runtime.sendMessage({ type: "start", call, streamId, browser })) {
      await badge("!", "Open Vaak and check Meetings → One-click setup.");
    }
  } catch {
    await badge("!", "Could not start. Rejoin Meet and check Vaak on this PC.");
  } finally {
    starting = false;
  }
});
