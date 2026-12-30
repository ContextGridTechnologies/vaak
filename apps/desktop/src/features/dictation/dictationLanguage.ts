import type { DictationLanguage } from "@/lib/tauri/system-settings";

export const languageOptions = [
  { id: "default", name: "Provider default", example: "Use the model’s usual settings" },
  { id: "en", name: "English", example: "We have a meeting tomorrow." },
  { id: "hi", name: "Hindi · हिन्दी", example: "कल मीटिंग है।" },
  { id: "hinglish", name: "Hinglish", example: "Kal meeting hai." },
  { id: "es", name: "Español", example: "Spanish" },
  { id: "fr", name: "Français", example: "French" },
  { id: "de", name: "Deutsch", example: "German" },
  { id: "it", name: "Italiano", example: "Italian" },
  { id: "pt", name: "Português", example: "Portuguese" },
] as const;

export function effectiveLanguage(choice: DictationLanguage | undefined, languages: readonly string[]): DictationLanguage {
  return choice && languages.includes(choice === "hinglish" ? "hi" : choice) ? choice : "default";
}

const languageNames = new Intl.DisplayNames(["en"], { type: "language" });
const variants: Record<string, string> = {
  sr_latn: "Serbian (Latin)", "no-Bokmål": "Norwegian Bokmål", "no-Nynorsk": "Norwegian Nynorsk",
  "ku-Kurmanji": "Kurdish (Kurmanji)", "ku-Sorani": "Kurdish (Sorani)",
  "ar-Levantine": "Levantine Arabic", "ar-Gulf": "Gulf Arabic",
  "uz-Latin-Russian": "Uzbek (Latin and Russian)", yue: "Cantonese",
};

export function languageName(code: string) {
  if (typeof variants[code] === "string") return variants[code];
  try { return languageNames.of(code) ?? code; } catch { return code; }
}

export function outputOptions(languages: readonly string[]) {
  const options: { id: string; name: string; example?: string }[] =
    languageOptions.filter(({ id }) => effectiveLanguage(id, languages) === id);
  for (const id of languages) {
    if (id === "hi-Deva" || id === "mr-Deva" || options.some(option => option.id === id)) continue;
    options.push({ id, name: languageName(id) });
  }
  return options;
}

const speechLocales: Record<string, string> = { en: "en-US", hi: "hi-IN", es: "es-ES", fr: "fr-FR", de: "de-DE", it: "it-IT", pt: "pt-BR" };

export function recognitionLanguage(provider: string, choice: DictationLanguage = "default") {
  if (choice === "default" || (provider === "vaak" && !["hi", "en", "hinglish"].includes(choice))) {
    return provider === "vaak" || provider === "device" ? "auto" : "en";
  }
  if (provider === "device" && choice === "hi") return "hi-Deva";
  if (provider === "deepgram" && choice === "hinglish") return "multi";
  const language = choice === "hinglish" ? "hi" : choice;
  return provider === "azure-ai-speech" ? speechLocales[language] : language;
}

// vaak: phonetic spelling is approximate. Extend common spellings for exceptions
// that cannot be inferred from the characters, especially English loanwords.
const spellings: Record<string, string> = {
  मैं: "main", में: "mein", यह: "yeh", वह: "woh", नहीं: "nahi", हैं: "hain",
  हूँ: "hoon", हूं: "hoon", क्या: "kya", क्यों: "kyun", भी: "bhi", ही: "hi",
  और: "aur", आप: "aap", चाहिए: "chahiye", अच्छा: "achha", ठीक: "theek",
  आज: "aaj", आऊँगा: "aaunga", आऊंगा: "aaunga", साथ: "saath", बात: "baat",
  "प्रोजेक्ट": "project", "अपडेट": "update", "मिनट": "minute", "ट्रेन": "train",
  "रिपोर्ट": "report", "लिंक": "link", "डॉक्यूमेंट": "document", "कंप्यूटर": "computer",
  "मीटिंग": "meeting", "मीटिंग्स": "meetings", "कॉल": "call", "मेल": "mail",
  "ईमेल": "email", "फाइल": "file", "फ़ाइल": "file", "टाइम": "time", "ऑफिस": "office",
  "प्लीज": "please", "प्लीज़": "please", "मैसेज": "message", "टीम": "team",
};
const consonants: Record<string, string> = {
  क: "k", ख: "kh", ग: "g", घ: "gh", ङ: "ng", च: "ch", छ: "chh", ज: "j", झ: "jh", ञ: "ny",
  ट: "t", ठ: "th", ड: "d", ढ: "dh", ण: "n", त: "t", थ: "th", द: "d", ध: "dh", न: "n",
  प: "p", फ: "ph", ब: "b", भ: "bh", म: "m", य: "y", र: "r", ल: "l", व: "v",
  श: "sh", ष: "sh", स: "s", ह: "h", ळ: "l", क़: "q", ख़: "kh", ग़: "gh", ज़: "z", फ़: "f", ड़: "d", ढ़: "dh",
};
const vowels: Record<string, string> = {
  अ: "a", आ: "aa", इ: "i", ई: "ee", उ: "u", ऊ: "oo", ऋ: "ri", ए: "e", ऐ: "ai", ओ: "o", औ: "au", ऑ: "o",
  "ा": "a", "ि": "i", "ी": "i", "ु": "u", "ू": "oo", "ृ": "ri", "े": "e", "ै": "ai", "ो": "o", "ौ": "au",
  "ॉ": "o", "ॅ": "e", "ं": "n", "ँ": "n", "ः": "h", "्": "",
};

function romanize(word: string) {
  const letters = word.normalize("NFC").replace(/[\u200c\u200d]/g, "");
  if (spellings[letters]) return spellings[letters];
  let output = "";
  for (let i = 0; i < letters.length; i++) {
    const first = i === 0;
    let letter = letters[i];
    if (letters[i + 1] === "़") letter += letters[++i];
    const consonant = consonants[letter];
    if (!consonant) {
      output += vowels[letter] ?? letter;
      continue;
    }
    output += consonant;
    const next = letters[i + 1];
    // Omit the inherent vowel at word endings and in words like करना (karna).
    const hasVowel = next in vowels && !/[ंँः]/.test(next);
    const omitSchwa = !first && consonants[next] && /[ािीुूेैोौ]/.test(letters[i + 2]) && letters[i - 1] !== "्";
    if (next && !hasVowel && !omitSchwa) output += "a";
  }
  return output;
}

export function formatDictation(text: string, choice?: DictationLanguage) {
  // Some multilingual models decode Hindi speech in the Urdu script, even with a Hindi hint.
  if ((choice === "hi" || choice === "hinglish") && /\p{Script=Arabic}{2}/u.test(text)) {
    throw new Error("The model returned a different script. Try a clearer recording or another Hindi model.");
  }
  if (choice !== "hinglish") return text;
  let previousEnd = 0;
  return text.replace(/[\u0900-\u0963\u0971-\u097f][\u0900-\u0963\u0971-\u097f\u200c\u200d]*|[०-९।॥]/gu, (word, offset: number) => {
    if (word === "।" || word === "॥") return ".";
    if (/[०-९]/.test(word)) return String(word.charCodeAt(0) - 0x966);
    const latin = romanize(word);
    const before = text.slice(previousEnd, offset);
    const firstWord = previousEnd === 0 && /^[\s"'“(]*$/.test(before);
    previousEnd = offset + word.length;
    return firstWord || /[.!?\n।॥][\s"'“(]*$/.test(before)
      ? latin.charAt(0).toUpperCase() + latin.slice(1) : latin;
  });
}
