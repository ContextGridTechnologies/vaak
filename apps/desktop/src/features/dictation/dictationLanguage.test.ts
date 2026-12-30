import { describe, expect, it } from "vitest";

import { effectiveLanguage, formatDictation, recognitionLanguage } from "./dictationLanguage";

describe("dictation languages", () => {
  it("distinguishes the spoken language from the requested script", () => {
    expect(recognitionLanguage("device", "hinglish")).toBe("hi");
    expect(recognitionLanguage("device", "hi")).toBe("hi-Deva");
    expect(recognitionLanguage("device", "ta")).toBe("ta");
    expect(recognitionLanguage("vaak", "hi")).toBe("hi");
    expect(recognitionLanguage("azure-ai-speech", "hinglish")).toBe("hi-IN");
    expect(recognitionLanguage("openai", "es")).toBe("es");
    expect(recognitionLanguage("vaak", "es")).toBe("auto");
    expect(recognitionLanguage("assemblyai", "en")).toBe("en");
    expect(recognitionLanguage("deepgram", "hinglish")).toBe("multi");
    expect(recognitionLanguage("device")).toBe("auto");
    expect(recognitionLanguage("openai")).toBe("en");
  });

  it("allows Hinglish only with Hindi recognition and restores it for a compatible model", () => {
    expect(effectiveLanguage("hinglish", ["en"])).toBe("default");
    expect(effectiveLanguage("hi", [])).toBe("default");
    expect(effectiveLanguage("hinglish", ["en", "hi"])).toBe("hinglish");
    expect(effectiveLanguage("pt", ["en", "hi"])).toBe("default");
    expect(effectiveLanguage("fr", ["en", "fr"])).toBe("fr");
  });

  it.each([
    ["आज प्रोजेक्ट की अपडेट भेज देना।", "Aaj project ki update bhej dena."],
    ["कल मीटिंग है।", "Kal meeting hai."],
    ["कल meeting है। मैं ३ बजे आऊँगा।", "Kal meeting hai. Main 3 baje aaunga."],
    ["नमस्ते, आप कैसे हैं?", "Namaste, aap kaise hain?"],
    ["API v2 ठीक है।\nफ़ाइल me@work.in पर भेज दो", "API v2 theek hai.\nFile me@work.in par bhej do"],
    ["Already in English! 10:30 IST", "Already in English! 10:30 IST"],
    ["", ""],
  ])("writes Hinglish locally for %s", (text, expected) => {
    expect(formatDictation(text, "hinglish")).toBe(expected);
    expect(formatDictation(text, "hi")).toBe(text);
    expect(formatDictation(text, "en")).toBe(text);
    expect(formatDictation(text)).toBe(text);
  });
});
