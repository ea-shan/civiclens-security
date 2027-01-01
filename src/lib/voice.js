import { speechLine } from "../briefing.js";

const LOCALE = { en: "en-IN", hi: "hi-IN", as: "as-IN" };
const NATURAL = /natural|neural|online|premium|enhanced|google/i;
const FEMALE = /samantha|neerja|swara|lekha|kiyara|yashica|priyom|aditi|veena|victoria|karen|moira|serena|fiona|tessa|kathy|allison|ava|susan|female/i;
const SILENCE = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";
const BREATH_MS = 1100;
const canSpeak = typeof window !== "undefined" && "speechSynthesis" in window;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

function pickVoice(code) {
  const voices = canSpeak ? speechSynthesis.getVoices() : [];
  const tagged = (prefix) => voices.filter((item) => item.lang.toLowerCase().replace("_", "-").startsWith(prefix));
  const pool = code === "en" ? [...tagged("en-in"), ...tagged("en")] : tagged(code);
  return pool.find((item) => NATURAL.test(item.name) && FEMALE.test(item.name))
    || pool.find((item) => NATURAL.test(item.name))
    || pool.find((item) => FEMALE.test(item.name))
    || pool[0] || null;
}

/** Strip markdown and full IDs so the spoken line stays short and human. */
export function spokenChat(text) {
  return String(text || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\b(?:ID|Id|id)\s*[:：]\s*/g, "")
    .replace(UUID, "")
    .replace(/\s+/g, " ")
    .trim();
}

let chatSpeaker = null;
let chatAbort = null;
let chatToken = 0;

function chatAudio() {
  if (!chatSpeaker && typeof Audio === "function") chatSpeaker = new Audio();
  return chatSpeaker;
}

export function unlockChatVoice() {
  const speaker = chatAudio();
  if (speaker?.paused) {
    speaker.onplay = speaker.onended = speaker.onerror = null;
    speaker.src = SILENCE;
    speaker.play().catch(() => {});
  }
  if (!canSpeak) return;
  const primer = new SpeechSynthesisUtterance(" ");
  primer.volume = 0;
  speechSynthesis.resume();
  speechSynthesis.speak(primer);
}

export function stopChatVoice() {
  chatToken += 1;
  chatAbort?.abort();
  chatAbort = null;
  const speaker = chatSpeaker;
  if (speaker) {
    speaker.onplay = speaker.onended = speaker.onerror = null;
    speaker.pause();
  }
  if (canSpeak) speechSynthesis.cancel();
}

function speakBrowser(text, lang) {
  if (!canSpeak) return Promise.resolve();
  return new Promise((resolve) => {
    const voice = pickVoice(lang);
    const line = new SpeechSynthesisUtterance(text);
    line.lang = voice?.lang || LOCALE[lang] || "en-IN";
    if (voice) line.voice = voice;
    line.rate = 1.08;
    line.onend = line.onerror = () => resolve();
    speechSynthesis.speak(line);
  });
}

async function speakGemini(text, lang, token) {
  chatAbort = new AbortController();
  const response = await fetch("/api/voice", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: text.slice(0, 600), lang }),
    signal: chatAbort.signal
  });
  const reply = await response.json();
  if (!response.ok) throw new Error(reply.error);
  if (token !== chatToken) return;
  const speaker = chatAudio();
  await new Promise((resolve, reject) => {
    speaker.onended = speaker.onerror = () => resolve();
    speaker.src = `data:${reply.mimeType};base64,${reply.audio}`;
    speaker.play().catch(reject);
  });
}

/** Speak a master-agent reply. Gemini first, then the browser. */
export async function speakChatLine(text, { lang = "en", gemini = false } = {}) {
  const line = spokenChat(text).slice(0, 600);
  if (!line) return;
  stopChatVoice();
  const token = chatToken;
  if (gemini) {
    try {
      await speakGemini(line, lang, token);
      return;
    } catch (error) {
      if (error.name === "AbortError" || token !== chatToken) return;
    }
  }
  if (token !== chatToken) return;
  await speakBrowser(line, lang);
}

/** Reads the commentary aloud, one line at a time. Gemini first when it is set up, then the browser. */
export class Commentator {
  constructor({ onLine = () => {}, onNote = () => {} }) {
    Object.assign(this, { onLine, onNote, gemini: false, on: false, lang: "en", place: "", queue: [], busy: false, token: 0, timer: 0, lastAt: 0, announced: false });
    // iOS only lets an audio element play later if a tap started it, so one element is reused.
    this.speaker = typeof Audio === "function" ? new Audio() : null;
    if (canSpeak) speechSynthesis.addEventListener("voiceschanged", () => this.describe());
  }

  /** Call from a tap, or phones will keep the voice silent. */
  unlock() {
    if (!this.on) return;
    if (this.gemini && this.speaker?.paused && !this.busy) {
      this.speaker.onplay = this.speaker.onended = this.speaker.onerror = null;
      this.speaker.src = SILENCE;
      this.speaker.play().catch(() => {});
    }
    if (!canSpeak) return;
    const primer = new SpeechSynthesisUtterance(" ");
    primer.volume = 0;
    speechSynthesis.resume();
    speechSynthesis.speak(primer);
  }

  say(text, kind = "scene") {
    if (!this.on) return;
    // Old scene lines are stale once a new one arrives. Readings stay in order.
    if (kind === "scene") this.queue = this.queue.filter((item) => item.kind !== "scene");
    // A new violation goes ahead of anything that is waiting.
    if (kind === "alert") this.queue.splice(this.queue.filter((item) => item.kind === "alert").length, 0, { text, kind });
    else this.queue.push({ text, kind });
    this.#pump();
  }

  stop() {
    clearTimeout(this.timer);
    this.timer = 0;
    this.queue = [];
    this.busy = false;
    this.token += 1;
    this.abort?.abort();
    if (this.speaker) {
      this.speaker.onplay = this.speaker.onended = this.speaker.onerror = null;
      this.speaker.pause();
    }
    if (canSpeak) speechSynthesis.cancel();
    this.onLine("");
  }

  describe() {
    const voice = pickVoice(this.lang);
    if (this.gemini) this.onNote("Voice by Gemini for English, Hindi and Assamese. The browser takes over if Gemini cannot speak.");
    else if (!canSpeak) this.onNote("This browser cannot speak. The transcript still updates.");
    else if (!voice) this.onNote("This device has no named voice for that language. The browser will still try.");
    else this.onNote(`Voice: ${voice.name}`);
  }

  #pump() {
    if (this.busy || this.timer || !this.queue.length) return;
    this.timer = setTimeout(() => {
      this.timer = 0;
      const item = this.queue.shift();
      if (item) this.#speak(item);
    }, Math.max(0, BREATH_MS - (Date.now() - this.lastAt)));
  }

  #speak(item) {
    this.busy = true;
    const token = this.token;
    const text = this.lang === "en" ? speechLine(this.announced, this.place, item.text) : item.text;
    this.announced = true;
    const started = () => { if (token === this.token) this.onLine(item.text); };
    const finished = () => {
      if (token !== this.token) return;
      this.busy = false;
      this.lastAt = Date.now();
      this.onLine("");
      this.#pump();
    };
    if (this.gemini) this.#gemini(item, text, token, started, finished);
    else this.#browser(item, text, started, finished);
  }

  #browser(item, text, started, finished) {
    const voice = pickVoice(this.lang);
    if (!canSpeak) return finished();
    const line = new SpeechSynthesisUtterance(text);
    line.lang = voice?.lang || LOCALE[this.lang];
    if (voice) line.voice = voice;
    line.rate = item.kind === "read" ? 0.9 : 1;
    line.onstart = started;
    line.onend = line.onerror = finished;
    speechSynthesis.speak(line);
  }

  async #gemini(item, text, token, started, finished) {
    this.abort = new AbortController();
    try {
      const response = await fetch("/api/voice", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: text.slice(0, 600), lang: this.lang }),
        signal: this.abort.signal
      });
      const reply = await response.json();
      if (!response.ok) throw new Error(reply.error);
      if (token !== this.token) return;
      this.speaker.onplay = started;
      this.speaker.onended = this.speaker.onerror = finished;
      this.speaker.src = `data:${reply.mimeType};base64,${reply.audio}`;
      await this.speaker.play();
    } catch (error) {
      if (error.name === "AbortError" || token !== this.token) return;
      this.onNote(error.message || "The Gemini voice is unavailable. Using this device's voice.");
      this.#browser(item, text, started, finished);
    }
  }
}

if (typeof process !== "undefined" && process.argv?.[1]?.endsWith("voice.js")) {
  const line = spokenChat("**ID:** 5bee1de9-8eb0-44a9-b232-26b78550cfbb Rider without a helmet at Dhansiri ghat.");
  if (line.includes("5bee1de9") || line.includes("**") || line.includes("ID:")) throw new Error("spoken ids");
  if (!line.includes("Dhansiri ghat") || !line.includes("helmet")) throw new Error("spoken text");
  console.log("voice ok");
}
