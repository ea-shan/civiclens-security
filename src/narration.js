/**
 * What the announcer says: a picture of the scene, then the violations CivicLens has confirmed.
 * Violations always come from the scene engine, never from a language model, so none can be made up.
 */
import { countPhrase, joinAnd, spokenKind } from "./briefing.js";
import { RULES } from "./scene.js";

const SETTLE_MS = 3000;
const BEAT_MS = 20000;
const QUIET_BEAT_MS = 60000;
const SURE = 0.75;
const JUST_SAID_MS = 15000;
const TYPE_OF = Object.fromEntries(Object.entries(RULES).flatMap(([type, rule]) => (rule.names || []).map((name) => [name, type])));

const WORDS = {
  en: {
    road: ["The road is quiet, with {}.", "It's moderately busy, with {}.", "It's busy here, with {}.", "The road is packed, with {}."],
    see: "I can see {}.",
    empty: "I can't see any vehicles or people right now.",
    none: "I haven't confirmed any violations.",
    maybe: "There may be {}, but I can't confirm that yet.",
    unsure: "I'm fairly sure, but please check the picture.",
    alert: {
      no_helmet: (n) => `${n === 1 ? "One rider has" : `${n} riders have`} no helmet on. That's a helmet violation.`,
      triple_riding: (n) => `${n === 1 ? "One bike is" : `${n} bikes are`} carrying three people. That's triple riding.`,
      overcrowded: (n) => `${n === 1 ? "One e-rickshaw has" : `${n} e-rickshaws have`} more than five people inside. That looks overloaded.`,
      elephant: () => "Careful, there's an elephant near the road.",
      cattle: () => "Careful, there are animals on the road.",
      congestion: () => "Traffic has stayed very heavy here for the last twenty seconds.",
      crowd: () => "A large crowd has gathered here.",
      stopped_vehicle: () => "A vehicle hasn't moved for two minutes."
    }
  },
  hi: {
    road: ["सड़क शांत है। सामने {}।", "सड़क पर थोड़ी भीड़ है। सामने {}।", "यहाँ काफ़ी भीड़ है। सामने {}।", "सड़क पूरी भरी हुई है। सामने {}।"],
    see: "सामने {}।",
    empty: "अभी कोई गाड़ी या व्यक्ति नहीं दिख रहा।",
    none: "अभी किसी उल्लंघन की पुष्टि नहीं हुई है।",
    maybe: "शायद {} भी है, पर अभी पक्का नहीं कह सकते।",
    unsure: "काफ़ी हद तक यही लगता है, पर तस्वीर ज़रूर देख लीजिए।",
    alert: {
      no_helmet: (n) => `${n === 1 ? "एक सवार" : `${n} सवारों`} ने हेलमेट नहीं पहना है। यह हेलमेट नियम का उल्लंघन है।`,
      triple_riding: (n) => `${n === 1 ? "एक बाइक पर तीन" : `${n} बाइकों पर तीन-तीन`} लोग सवार हैं। यह ट्रिपल राइडिंग है।`,
      overcrowded: (n) => `${n === 1 ? "एक" : n} ई-रिक्शा में पाँच से ज़्यादा लोग हैं। यह ओवरलोड लगता है।`,
      elephant: () => "सावधान, सड़क के पास हाथी है।",
      cattle: () => "सावधान, सड़क पर जानवर हैं।",
      congestion: () => "पिछले बीस सेकंड से यहाँ बहुत ज़्यादा ट्रैफिक है।",
      crowd: () => "यहाँ बड़ी भीड़ जमा है।",
      stopped_vehicle: () => "एक गाड़ी दो मिनट से हिली नहीं है।"
    }
  },
  as: {
    road: ["ৰাস্তাটো শান্ত। সন্মুখত {}।", "ৰাস্তাত অলপ ভিৰ আছে। সন্মুখত {}।", "ইয়াত যথেষ্ট ভিৰ। সন্মুখত {}।", "ৰাস্তাটো একেবাৰে ভৰি আছে। সন্মুখত {}।"],
    see: "সন্মুখত {}।",
    empty: "এতিয়া কোনো গাড়ী বা মানুহ দেখা নাই।",
    none: "এতিয়ালৈকে কোনো নিয়ম উলংঘন নিশ্চিত হোৱা নাই।",
    maybe: "হয়তো {} আছে, কিন্তু এতিয়াও নিশ্চিত নহয়।",
    unsure: "প্ৰায় নিশ্চিত, তথাপি ছবিখন চাই লওক।",
    alert: {
      no_helmet: (n) => `${n === 1 ? "এজন" : `${n} জন`} আৰোহীয়ে হেলমেট পিন্ধা নাই। এয়া হেলমেট নিয়মৰ উলংঘন।`,
      triple_riding: (n) => `${n === 1 ? "এখন" : `${n} খন`} বাইকত তিনিজনকৈ মানুহ উঠিছে। এয়া নিয়মৰ উলংঘন।`,
      overcrowded: (n) => `${n === 1 ? "এখন" : `${n} খন`} ই-ৰিক্সাত পাঁচজনতকৈ বেছি মানুহ আছে।`,
      elephant: () => "সাৱধান, ৰাস্তাৰ কাষত হাতী আছে।",
      cattle: () => "সাৱধান, ৰাস্তাত জন্তু আছে।",
      congestion: () => "যোৱা বিশ ছেকেণ্ড ধৰি ইয়াত যান-জঁট বহুত বেছি।",
      crowd: () => "ইয়াত বহুত মানুহ গোট খাইছে।",
      stopped_vehicle: () => "এখন গাড়ী দুই মিনিট ধৰি লৰচৰ কৰা নাই।"
    }
  }
};
const wordsFor = (lang) => WORDS[lang] || WORDS.en;
const fill = (template, value) => template.replace("{}", value);
const band = (density) => (density >= 80 ? 3 : density >= 50 ? 2 : density >= 25 ? 1 : 0);

/** Splits what the camera shows into plain things, confirmed rule hits, and hits still in doubt. */
export function sceneFacts(view, { mode = "traffic", rules = {} } = {}) {
  const counts = {};
  const possible = {};
  const confirmed = view.confirmed || [];
  const known = new Set(confirmed.map((item) => TYPE_OF[item.name]));
  for (const { name } of [...view.detections, ...(view.crowded || [])]) {
    const kind = spokenKind(name);
    if (kind === "thing") counts[name] = (counts[name] || 0) + 1;
    else if (kind === "alert" && mode === "traffic" && rules[TYPE_OF[name]] !== false && !known.has(TYPE_OF[name])) possible[name] = (possible[name] || 0) + 1;
  }
  return { mode, counts, possible, confirmed: mode === "traffic" ? confirmed : [], density: view.metrics.density, vehicles: view.metrics.vehicles };
}

export function sceneLine(facts, lang = "en") {
  const words = wordsFor(lang);
  const things = Object.entries(facts.counts).sort((a, b) => b[1] - a[1]);
  if (!things.length) return Object.keys(facts.possible).length || facts.confirmed.length ? "" : words.empty;
  const list = joinAnd(things.map(([name, count]) => countPhrase(count, name, lang)), lang);
  return fill(facts.mode === "traffic" && facts.vehicles ? words.road[band(facts.density)] : words.see, list);
}

export function alertLine(type, count, confidence, lang = "en") {
  const words = wordsFor(lang);
  const line = words.alert[type]?.(Math.max(1, count)) || "";
  return line && confidence !== null && confidence < SURE ? `${line} ${words.unsure}` : line;
}

export function violationLine(facts, lang = "en") {
  const words = wordsFor(lang);
  const byType = new Map();
  for (const { name, count, confidence } of facts.confirmed) {
    const row = byType.get(TYPE_OF[name]) || { count: 0, confidence: 1 };
    byType.set(TYPE_OF[name], { count: row.count + count, confidence: Math.min(row.confidence, confidence) });
  }
  const lines = [...byType].map(([type, row]) => alertLine(type, row.count, null, lang));
  if ([...byType.values()].some((row) => row.confidence < SURE)) lines.push(words.unsure);
  const doubts = Object.entries(facts.possible).map(([name, count]) => countPhrase(count, name, lang));
  if (doubts.length) lines.push(fill(words.maybe, joinAnd(doubts, lang)));
  if (!lines.length && !facts.justSaid && facts.mode === "traffic" && facts.vehicles) lines.push(words.none);
  return lines.join(" ");
}

/** Decides when to speak: a new alert at once, the whole scene only when it has changed. */
export class Narrator {
  constructor() {
    Object.assign(this, { firstAt: null, beatAt: -Infinity, shape: "", detail: "", saidAt: new Map() });
  }

  /** Leaves out violations announced moments ago, so the scene does not repeat the alert. */
  unsaid(facts, now = Date.now()) {
    const confirmed = facts.confirmed.filter((item) => now - (this.saidAt.get(TYPE_OF[item.name]) ?? -Infinity) >= JUST_SAID_MS);
    return { ...facts, confirmed, justSaid: confirmed.length < facts.confirmed.length };
  }

  next(view, { now = Date.now(), lang = "en", mode = "traffic", rules } = {}) {
    this.firstAt ??= now;
    const facts = sceneFacts(view, { mode, rules });
    const alerts = mode !== "traffic" ? [] : [...new Set(view.alerts.map((alert) => alert.type))].map((type) => {
      const same = view.alerts.filter((alert) => alert.type === type);
      return alertLine(type, same.length, same[0].confidence === null ? null : Math.min(...same.map((alert) => alert.confidence)), lang);
    }).filter(Boolean);
    for (const alert of view.alerts) this.saidAt.set(alert.type, now);
    const shape = JSON.stringify([band(facts.density), Object.keys(facts.counts).sort(), facts.confirmed.map((item) => item.name).sort(), Object.keys(facts.possible).sort()]);
    const detail = JSON.stringify(facts.counts);
    const waited = now - this.beatAt;
    const beat = now - this.firstAt >= SETTLE_MS
      && ((waited >= BEAT_MS && shape !== this.shape) || (waited >= QUIET_BEAT_MS && detail !== this.detail));
    if (beat) Object.assign(this, { beatAt: now, shape, detail });
    return { facts, alerts, beat };
  }
}
