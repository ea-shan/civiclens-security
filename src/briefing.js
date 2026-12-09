const NAMES = {
  double_ride: "double riding",
  without_helmet: "rider without a helmet",
  count: "objects",
  output: "objects"
};

const SKIP_NUMBER = new Set([
  "x", "y", "width", "height", "confidence", "class_confidence",
  "class_id", "detection_id", "tracker_id", "parent_id"
]);

function label(key) {
  return NAMES[key] || String(key).replace(/_/g, " ");
}

export const LANGUAGES = { en: "English", hi: "हिन्दी", as: "অসমীয়া" };

const FEELINGS = {
  angry: { hi: "गुस्से में", as: "খঙাল" },
  happy: { hi: "खुश", as: "সুখী" },
  sad: { hi: "उदास", as: "দুখী" },
  confused: { hi: "उलझन में", as: "বিভ্ৰান্ত" },
  neutral: { hi: "शांत", as: "শান্ত" },
  fearful: { hi: "डरा हुआ", as: "ভয়াতুৰ" },
  disgusted: { hi: "नाराज़", as: "বিৰক্ত" },
  surprised: { hi: "हैरान", as: "আচৰিত" },
  smiling: { hi: "मुस्कुराता", as: "হাঁহিমুখীয়া" }
};

// en: [one, many] (default adds "s"), hi: noun, as: [noun, classifier] (default "টা").
// quiet rows show on cards but are never spoken; alert rows lead the commentary.
const VOCAB = {
  person: { en: ["person", "people"], hi: "व्यक्ति", as: ["মানুহ", "জন"], group: "people" },
  car: { hi: "कार", as: ["গাড়ী", "খন"], group: "vehicles" },
  bus: { en: ["bus", "buses"], hi: "बस", as: ["বাছ", "খন"], group: "vehicles" },
  truck: { hi: "ट्रक", as: ["ট্ৰাক", "খন"], group: "vehicles" },
  train: { hi: "ट्रेन", as: ["ৰে'ল", "খন"], group: "vehicles" },
  boat: { hi: "नाव", as: ["নাও", "খন"], group: "vehicles" },
  airplane: { hi: "हवाई जहाज़", as: ["উৰাজাহাজ", "খন"], group: "vehicles" },
  "number plate": { hi: "नंबर प्लेट", as: ["নম্বৰ প্লেট", "খন"], group: "vehicles", quiet: true },
  motorcycle: { hi: "बाइक", as: ["বাইক", "খন"], group: "bikes" },
  bicycle: { hi: "साइकिल", as: ["চাইকেল", "খন"], group: "bikes" },
  "rider with a helmet": { en: ["rider with a helmet", "riders with helmets"], hi: "हेलमेट पहने सवार", as: ["হেলমেট পিন্ধা আৰোহী", "জন"], group: "bikes" },
  "rider without a helmet": { en: ["rider without a helmet", "riders without helmets"], hi: "बिना हेलमेट सवार", as: ["হেলমেট নোহোৱা আৰোহী", "জন"], group: "bikes", alert: true },
  "single rider": { group: "bikes", quiet: true },
  "two riders": { group: "bikes", quiet: true },
  "three riders": { en: ["bike with three riders", "bikes with three riders"], hi: "तीन सवारी वाली बाइक", as: ["তিনিজন উঠা বাইক", "খন"], group: "bikes", alert: true },
  "auto rickshaw": { hi: "ऑटो रिक्शा", as: ["অটো ৰিক্সা", "খন"], group: "rickshaws" },
  "e-rickshaw": { hi: "ई-रिक्शा", as: ["ই-ৰিক্সা", "খন"], group: "rickshaws" },
  "overcrowded e-rickshaw": { hi: "ओवरलोड ई-रिक्शा", as: ["অতিৰিক্ত যাত্ৰী থকা ই-ৰিক্সা", "খন"], group: "rickshaws", alert: true },
  "traffic light": { hi: "ट्रैफिक लाइट", as: ["ট্ৰেফিক লাইট", "টা"] },
  cat: { hi: "बिल्ली", as: ["মেকুৰী", "টা"] },
  dog: { hi: "कुत्ता", as: ["কুকুৰ", "টা"] },
  cow: { hi: "गाय", as: ["গৰু", "জনী"] },
  bird: { hi: "पक्षी", as: ["চৰাই", "টা"] },
  umbrella: { hi: "छाता", as: ["ছাতি", "খন"] },
  backpack: { hi: "बैग", as: ["বেগ", "টা"] },
  handbag: { hi: "हैंडबैग", as: ["হাতবেগ", "টা"] },
  bottle: { hi: "बोतल", as: ["বটল", "টা"] },
  chair: { hi: "कुर्सी", as: ["চকী", "খন"] },
  bed: { hi: "बिस्तर", as: ["বিচনা", "খন"] },
  book: { hi: "किताब", as: ["কিতাপ", "খন"] },
  "cell phone": { hi: "मोबाइल", as: ["ম'বাইল", "টা"] },
  laptop: { hi: "लैपटॉप", as: ["লেপটপ", "টা"] },
  TV: { hi: "टीवी", as: ["টিভি", "টা"] },
  refrigerator: { hi: "फ्रिज", as: ["ফ্ৰিজ", "টা"] }
};

const ALIASES = {
  "without helmet": "rider without a helmet",
  "with helmet": "rider with a helmet",
  licence: "number plate",
  license: "number plate",
  "double rider": "two riders",
  "triple rider": "three riders",
  "e rickshaw": "e-rickshaw",
  tv: "TV",
  smile: "smiling",
  fear: "fearful",
  disgust: "disgusted",
  surprise: "surprised"
};

export const GROUPS = [
  ["alerts", "Alerts"],
  ["people", "People"],
  ["bikes", "Bikes and riders"],
  ["rickshaws", "Rickshaws"],
  ["vehicles", "Vehicles"],
  ["faces", "Faces"],
  ["objects", "Objects"]
];

const SAY = {
  en: {
    see: ["Right now I can see {}.", "Looks like {} in view.", "I'm seeing {}.", "I can spot {}."],
    alert: "Heads up, {}.",
    face: ["The face looks {}.", "The faces look {}."],
    read: "It reads: {}",
    objects: (n) => `${n} ${n === 1 ? "object" : "objects"} in frame.`,
    clear: "Clear frame.",
    and: "and"
  },
  hi: {
    see: ["अभी कैमरे में {}।", "यहाँ नज़र आ रहा है: {}।", "देखिए, सामने {}।"],
    alert: "ध्यान दीजिए, {}।",
    face: ["चेहरा {} लग रहा है।", "चेहरे {} लग रहे हैं।"],
    read: "लिखा है: {}",
    objects: (n) => `फ्रेम में ${n} चीज़ें।`,
    clear: "फ्रेम खाली है।",
    and: "और"
  },
  as: {
    see: ["এতিয়া মই {} দেখিছোঁ।", "ইয়াত {} দেখা গৈছে।", "চাওক, সন্মুখত {}।"],
    alert: "সাৱধান, {}।",
    face: ["মুখখন {} যেন লাগিছে।", "মুখবোৰ {} যেন লাগিছে।"],
    read: "লিখা আছে: {}",
    objects: (n) => `ফ্ৰেমত ${n} টা বস্তু।`,
    clear: "ফ্ৰেম খালী।",
    and: "আৰু"
  }
};

function fill(template, value) {
  return template.replace("{}", value);
}

// Same content always picks the same opener, so nextLines still sees a stable line.
function opener(options, key) {
  let hash = 0;
  for (const char of key) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return options[hash % options.length];
}

function spokenName(name) {
  const text = String(name).replace(/[_-]/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
  if (ALIASES[text]) return ALIASES[text];
  if (text.includes("rickshaw")) return text.startsWith("e ") ? "e-rickshaw" : "auto rickshaw";
  return text;
}

function moodLine(feelings, lang) {
  if (!feelings.length) return "";
  const total = feelings.reduce((sum, [, count]) => sum + count, 0);
  const names = [];
  for (const [name] of feelings) {
    const word = lang === "en" ? name : FEELINGS[name]?.[lang] || name;
    if (!names.includes(word)) names.push(word);
  }
  // ponytail: one line for every face; split per box if two people need separate lines
  return fill(SAY[lang].face[total > 1 ? 1 : 0], joinAnd(names, lang));
}

function plural(name) {
  if (name === "person") return "people";
  if (name.endsWith("s")) return name;
  return `${name}s`;
}

function countPhrase(count, name, lang = "en") {
  const words = VOCAB[name] || {};
  if (lang === "hi") return `${count === 1 ? "एक" : count} ${words.hi || name}`;
  if (lang === "as") {
    const [noun, unit] = words.as || [name, "টা"];
    return count === 1 ? `এ${unit} ${noun}` : `${count} ${unit} ${noun}`;
  }
  const [one, many] = words.en || [name, plural(name)];
  return count === 1 ? `${/^[aeiou]/i.test(one) ? "an" : "a"} ${one}` : `${count} ${many}`;
}

function joinAnd(items, lang = "en") {
  if (items.length <= 1) return items[0] || "";
  return `${items.slice(0, -1).join(", ")} ${SAY[lang].and} ${items.at(-1)}`;
}

const TRAFFIC_NAMES = new Set([
  "car", "bus", "truck", "train", "boat", "airplane", "motorcycle", "bicycle",
  "number plate", "traffic light",
  "rider with a helmet", "rider without a helmet", "single rider", "two riders", "three riders",
  "auto rickshaw", "e-rickshaw", "overcrowded e-rickshaw"
]);

// ponytail: pixel boxes use 72px; 0–1 boxes use 0.15 of the frame. Only a close face is worth saying.
function faceInFocus(item) {
  if (!FEELINGS[item.name]) return false;
  const span = Math.max(Number(item.width) || 0, Number(item.height) || 0);
  if (span <= 0) return false;
  const close = span > 1.5 ? span >= 72 : span >= 0.15;
  return close && (item.confidence == null || item.confidence >= 0.4);
}

// ponytail: an e-rickshaw seats 4 plus the driver; counts person centres inside its box.
// Hidden passengers undercount, so it misses more than it false-alarms. Upgrade: train an "overcrowded" class.
const TOTO_LIMIT = 5;
function overcrowdedTotos(detections) {
  const people = detections.filter((item) => item.name === "person" && Number.isFinite(item.x));
  return detections.filter((toto) => toto.name === "e-rickshaw" && toto.width > 0).filter((toto) => {
    const inside = people.filter((person) =>
      Math.abs(person.x - toto.x) <= toto.width * 0.55 && Math.abs(person.y - toto.y) <= toto.height * 0.55);
    return inside.length > TOTO_LIMIT;
  }).length;
}

function groupOf(name) {
  if (VOCAB[name]?.alert) return "alerts";
  if (FEELINGS[name]) return "faces";
  return VOCAB[name]?.group || "objects";
}

function buildCards(detections, ignored) {
  const rows = new Map();
  for (const item of detections) {
    const row = rows.get(item.name) || { name: item.name, count: 0, confidence: 0, wrong: ignored.has(item.name) };
    row.count += 1;
    row.confidence = Math.max(row.confidence, item.confidence || 0);
    rows.set(item.name, row);
  }
  return GROUPS.map(([id, title]) => ({ id, title, rows: [...rows.values()].filter((row) => groupOf(row.name) === id) }))
    .filter((card) => card.rows.length);
}

function sentence(text) {
  return text.endsWith(".") ? text : `${text}.`;
}

function readText(chunks) {
  const text = chunks.join(" ").replace(/\s+/g, " ").trim();
  const words = text.match(/[A-Za-z]{3,}/g) || [];
  const letters = text.replace(/[^A-Za-z]/g, "");
  if (words.length < 2 && letters.length < 8) return "";
  return text;
}

function walk(value, key, found, depth) {
  if (value == null || depth > 6) return;
  if (typeof value === "number" && Number.isFinite(value)) {
    if (!SKIP_NUMBER.has(key)) found.numbers.push([key || "count", value]);
    return;
  }
  if (typeof value === "boolean") {
    if (key) found.flags.push([key, value]);
    return;
  }
  if (typeof value === "string") {
    if (key === "text") found.texts.push(value);
    return;
  }
  if (typeof value !== "object") return;
  if (value.type === "base64") return;
  if (Array.isArray(value)) {
    if (key === "text" && value.every((item) => typeof item === "string")) {
      found.texts.push(...value);
      return;
    }
    const classes = value.map((item) => item && (item.class || item.class_name || item.label));
    if (value.length && classes.every((name) => typeof name === "string")) {
      value.forEach((item, index) => found.detections.push({
        name: spokenName(classes[index]),
        confidence: item.confidence,
        x: item.x,
        y: item.y,
        width: item.width,
        height: item.height
      }));
      return;
    }
    for (const item of value) walk(item, key, found, depth + 1);
    return;
  }
  for (const [childKey, child] of Object.entries(value)) {
    if (childKey === "image" || childKey === "annotated" || childKey === "visualization") continue;
    walk(child, childKey, found, depth + 1);
  }
}

export function inferencePayload(message) {
  if (!message || typeof message !== "object" || Array.isArray(message)) return message;
  if ("serialized_output_data" in message || Array.isArray(message.errors)) {
    return message.serialized_output_data ?? {};
  }
  return message;
}

function gzipOffset(bytes) {
  const limit = Math.min(bytes.length - 1, 32);
  for (let index = 0; index < limit; index += 1) {
    if (bytes[index] === 0x1f && bytes[index + 1] === 0x8b) return index;
  }
  return -1;
}

async function inflate(bytes) {
  const start = gzipOffset(bytes);
  if (start < 0) return bytes;
  const stream = new Blob([bytes.subarray(start)]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function decodeInferenceMessage(buffer, pending = new Map()) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 12) return null;
  const view = new DataView(buffer);
  const frameId = view.getUint32(0, true);
  const index = view.getUint32(4, true);
  const total = view.getUint32(8, true) || 1;
  let bytes = new Uint8Array(buffer, 12);
  if (total > 1 && total < 64) {
    let bucket = pending.get(frameId);
    if (!bucket || bucket.total !== total) {
      bucket = { total, parts: new Map() };
      pending.set(frameId, bucket);
    }
    bucket.parts.set(index, bytes);
    if (bucket.parts.size < total) return null;
    const size = [...bucket.parts.values()].reduce((sum, part) => sum + part.length, 0);
    const joined = new Uint8Array(size);
    let offset = 0;
    for (let partIndex = 0; partIndex < total; partIndex += 1) {
      const part = bucket.parts.get(partIndex);
      if (!part) return null;
      joined.set(part, offset);
      offset += part.length;
    }
    pending.delete(frameId);
    bytes = joined;
  }
  const text = new TextDecoder().decode(await inflate(bytes)).trim();
  if (!text.startsWith("{") && !text.startsWith("[")) return null;
  return JSON.parse(text);
}

export function describeInference(payload, place = "This camera", { lang = "en", ignored = new Set(), mode = "traffic" } = {}) {
  const say = SAY[lang] || SAY.en;
  if (!SAY[lang]) lang = "en";
  const found = { detections: [], numbers: [], flags: [], texts: [] };
  walk(payload, "", found, 0);
  if (mode !== "traffic") {
    found.detections = found.detections.filter((item) => !TRAFFIC_NAMES.has(item.name));
    found.flags = found.flags.filter(([key]) => !/helmet|ride|plate|licen/i.test(String(key)));
  }
  const crowded = mode === "traffic" ? overcrowdedTotos(found.detections) : 0;
  for (let index = 0; index < crowded; index += 1) found.detections.push({ name: "overcrowded e-rickshaw" });

  const tallies = new Map();
  for (const { name } of found.detections) tallies.set(name, (tallies.get(name) || 0) + 1);
  const spoken = [...tallies].filter(([name]) => !ignored.has(name) && !VOCAB[name]?.quiet);
  const focused = new Map();
  for (const item of found.detections) {
    if (!faceInFocus(item) || ignored.has(item.name)) continue;
    focused.set(item.name, (focused.get(item.name) || 0) + 1);
  }
  const warnings = spoken.filter(([name]) => VOCAB[name]?.alert);
  const things = spoken.filter(([name]) => !FEELINGS[name] && !VOCAB[name]?.alert);
  const facts = [...tallies].map(([name, count]) => `${name}: ${count}`);
  for (const [key, on] of found.flags) facts.push(`${label(key)}: ${on ? "yes" : "no"}`);

  const seen = new Set();
  const extra = [];
  for (const [key, count] of found.numbers) {
    if (seen.has(key)) continue;
    seen.add(key);
    if (tallies.has(key.toLowerCase())) continue;
    if (tallies.size && (key === "count" || key === "output")) continue;
    facts.push(`${label(key)}: ${count}`);
    if (count !== 0 && key !== "count" && key !== "output") extra.push(`${count} ${count === 1 ? label(key) : plural(label(key))}`);
  }
  const flagged = found.flags.filter(([, on]) => on).map(([key]) => label(key));

  const lines = [];
  const alertList = [...warnings.map(([name, count]) => countPhrase(count, name, lang)), ...flagged];
  if (alertList.length) lines.push(fill(say.alert, joinAnd(alertList, lang)));
  const total = found.numbers.find(([key]) => key === "count" || key === "output");
  if (things.length) {
    const list = joinAnd(things.map(([name, count]) => countPhrase(count, name, lang)), lang);
    lines.push(fill(opener(say.see, list), list));
  } else if (!tallies.size && total && total[1] !== 0) {
    lines.push(say.objects(total[1]));
  }
  if (extra.length) lines.push(sentence(joinAnd(extra, lang)));
  const scene = lines.join(" ");
  const mood = moodLine([...focused], lang);
  const reading = readText(found.texts);
  if (reading) facts.push(`text: ${reading}`);

  const heard = found.detections.length + found.numbers.length + found.flags.length + found.texts.length > 0;
  const said = [scene, mood, reading ? sentence(fill(say.read, reading)) : ""].filter(Boolean).join(" ");
  const headline = said || (heard ? say.clear : "No inference yet.");
  const cards = buildCards(found.detections, ignored);
  return {
    headline,
    spoken: `${place}. ${headline}`,
    facts,
    scene,
    mood,
    reading,
    cards,
    alerts: alertList,
    readLead: say.read
  };
}

function wordOverlap(known, incoming) {
  const left = new Set(known.toLowerCase().match(/[a-z]{3,}/g) || []);
  const right = incoming.toLowerCase().match(/[a-z]{3,}/g) || [];
  if (!left.size || !right.length) return 0;
  return right.filter((word) => left.has(word)).length / right.length;
}

function readingBeats(text) {
  const sentences = text.split(/(?<=[.!?])\s+/).map((part) => part.trim()).filter(Boolean);
  const beats = [];
  for (const part of sentences.length ? sentences : [text]) {
    const words = part.split(/\s+/);
    // ponytail: 16-word breaths; a sentence splitter is enough until a page needs real prosody
    if (words.length <= 16) beats.push(part);
    else for (let index = 0; index < words.length; index += 16) beats.push(words.slice(index, index + 16).join(" "));
  }
  return beats;
}

function freshReading(said, next) {
  if (!next || next === said) return null;
  if (!said) return { text: next, lead: true };
  if (said.toLowerCase().includes(next.toLowerCase())) return null;
  const tail = next.slice(said.length).replace(/^[\s,.;:-]+/, "").trim();
  const sameOpening = next.toLowerCase().startsWith(said.toLowerCase().slice(0, Math.min(32, said.length)));
  if (sameOpening && tail.replace(/[^A-Za-z]/g, "").length >= 8) return { text: tail, lead: false };
  if (wordOverlap(said, next) >= 0.6) return null;
  return { text: next, lead: true };
}

export function nextLines(memory, brief) {
  const state = {
    scene: memory?.scene || "",
    mood: memory?.mood || "",
    reading: memory?.reading || "",
    pendingScene: memory?.pendingScene || "",
    pendingMood: memory?.pendingMood || "",
    pendingReading: memory?.pendingReading || ""
  };
  const lines = [];
  const hold = (valueKey, pendingKey, incoming, kind) => {
    const value = incoming || "";
    if (!value || value === state[valueKey]) return;
    lines.push({ kind, text: value });
    state[valueKey] = value;
    state[pendingKey] = "";
  };
  hold("scene", "pendingScene", brief?.scene, "scene");
  hold("mood", "pendingMood", brief?.mood, "mood");

  const reading = brief?.reading || "";
  if (reading && reading !== state.reading) {
    const pending = state.pendingReading;
    const confirmed = reading === pending || (pending && wordOverlap(pending, reading) >= 0.55);
    if (confirmed) {
      const chosen = reading.length >= pending.length ? reading : pending;
      const piece = freshReading(state.reading, chosen);
      if (piece) {
        const beats = readingBeats(piece.text);
        if (piece.lead) beats[0] = fill(brief?.readLead || SAY.en.read, beats[0]);
        for (const text of beats) lines.push({ kind: "read", text });
        state.reading = chosen;
      } else state.reading = state.reading.length >= chosen.length ? state.reading : chosen;
      state.pendingReading = "";
    } else state.pendingReading = reading;
  }
  return { lines, memory: state };
}

export function speechLine(announced, place, headline) {
  return announced ? headline : `${place}. ${headline}`;
}

async function checkBriefing() {
  const count = describeInference({ count: 3 }, "Dhansiri ghat");
  if (count.spoken !== "Dhansiri ghat. 3 objects in frame.") throw new Error(count.spoken);

  const clear = describeInference({ count: 0 }, "Dhansiri ghat");
  if (!clear.spoken.endsWith("Clear frame.")) throw new Error(clear.spoken);

  const cars = describeInference({
    count: 3,
    predictions: [{ class: "car" }, { class: "car" }, { class: "person" }]
  }, "Dhansiri ghat");
  if (!cars.headline.includes("2 cars and a person")) throw new Error(cars.headline);
  if (describeInference({ predictions: [{ class: "car" }, { class: "car" }, { class: "person" }] }).headline !== cars.headline) throw new Error("opener not stable");
  if (cars.facts.includes("objects: 3")) throw new Error(cars.facts.join("|"));

  const alerts = describeInference({ alerts: { double_ride: true, garbage: 0 } }, "Dhansiri ghat");
  if (!alerts.spoken.includes("double riding")) throw new Error(alerts.spoken);
  if (alerts.spoken.includes("garbage")) throw new Error(alerts.spoken);
  if (!alerts.facts.includes("garbage: 0")) throw new Error(alerts.facts.join("|"));

  const mixed = describeInference({
    predictions: [{ class: "car" }],
    alerts: { flood: 1 }
  }, "Dhansiri ghat");
  if (!mixed.headline.includes("a car") || !mixed.headline.endsWith(" 1 flood.")) throw new Error(mixed.headline);

  const room = describeInference({
    count: 4,
    predictions: {
      image: { width: 640, height: 480 },
      predictions: [
        { class: "person", confidence: 0.9, x: 1, y: 2, width: 10, height: 20, class_id: 1 },
        { class: "bed", confidence: 0.8, x: 1, y: 2, width: 10, height: 20 },
        { class: "refrigerator", confidence: 0.7, x: 1, y: 2, width: 10, height: 20 },
        { class: "car", confidence: 0.6, x: 1, y: 2, width: 10, height: 20 }
      ]
    }
  }, "Dhansiri ghat");
  if (!room.headline.includes("a person, a bed, a refrigerator and a car")) throw new Error(room.headline);
  if (room.spoken.includes("640") || room.spoken.includes("0.9")) throw new Error(room.spoken);

  const rickshaw = describeInference({ predictions: [{ class: "Auto Rickshaw" }, { class: "person" }] }, "Dhansiri ghat");
  if (!rickshaw.headline.includes("an auto rickshaw and a person")) throw new Error(rickshaw.headline);

  const road = describeInference({
    predictions: [{ class: "motorcycle" }],
    helmets: [{ class: "Without Helmet" }, { class: "licence" }],
    riders: [{ class: "triple_rider" }]
  });
  if (!road.scene.startsWith("Heads up, a rider without a helmet and a bike with three riders.")) throw new Error(road.scene);
  if (road.scene.includes("plate")) throw new Error(road.scene);
  if (!road.scene.includes("a motorcycle")) throw new Error(road.scene);
  const bikes = road.cards.find((card) => card.id === "bikes");
  if (!bikes || bikes.rows[0].name !== "motorcycle") throw new Error(JSON.stringify(road.cards));
  if (!road.cards.find((card) => card.id === "vehicles")?.rows.some((row) => row.name === "number plate")) throw new Error("plate card");
  if (road.cards[0].id !== "alerts" || road.cards[0].rows.length !== 2) throw new Error(JSON.stringify(road.cards[0]));

  const passengers = Array.from({ length: 6 }, (_, index) => ({ class: "person", x: 100 + index * 5, y: 100, width: 20, height: 40, confidence: 0.8 }));
  const packed = describeInference({ predictions: passengers, totos: [{ class: "E-Rickshaw", x: 110, y: 100, width: 80, height: 90, confidence: 0.9 }] });
  if (!packed.scene.startsWith("Heads up, an overcrowded e-rickshaw.")) throw new Error(packed.scene);
  const roomy = describeInference({ predictions: passengers.slice(0, 5), totos: [{ class: "E-Rickshaw", x: 110, y: 100, width: 80, height: 90 }] });
  if (roomy.scene.includes("overcrowded")) throw new Error(roomy.scene);
  const far = describeInference({ predictions: passengers.map((person) => ({ ...person, x: person.x + 400 })), totos: [{ class: "E-Rickshaw", x: 110, y: 100, width: 80, height: 90 }] });
  if (far.scene.includes("overcrowded")) throw new Error(far.scene);

  const hindi = describeInference({ predictions: [{ class: "car" }, { class: "person" }, { class: "person" }], helmets: [{ class: "Without Helmet" }] }, "Dhansiri ghat", { lang: "hi" });
  if (!hindi.scene.startsWith("ध्यान दीजिए, एक बिना हेलमेट सवार।") || !hindi.scene.includes("एक कार और 2 व्यक्ति")) throw new Error(hindi.scene);
  const assamese = describeInference({ predictions: [{ class: "car" }, { class: "person" }, { class: "person" }], emotions: [{ class: "Happy", width: 140, height: 160, confidence: 0.9 }] }, "Dhansiri ghat", { lang: "as" });
  if (!assamese.scene.includes("এখন গাড়ী আৰু 2 জন মানুহ") || assamese.mood !== "মুখখন সুখী যেন লাগিছে।") throw new Error(`${assamese.scene} ${assamese.mood}`);
  if (describeInference({ text: "Civic Lens Ward office" }, "x", { lang: "hi" }).headline !== "लिखा है: Civic Lens Ward office.") throw new Error("hindi reading");

  const marked = describeInference({ predictions: [{ class: "car", confidence: 0.4 }, { class: "person" }] }, "x", { ignored: new Set(["car"]) });
  if (marked.scene.includes("car") || !marked.scene.includes("a person")) throw new Error(marked.scene);
  const carRow = marked.cards.find((card) => card.id === "vehicles").rows[0];
  if (!carRow.wrong || carRow.confidence !== 0.4) throw new Error(JSON.stringify(carRow));

  const mood = describeInference({
    predictions: [{ class: "person" }],
    emotions: [{ class: "Happy", width: 120, height: 140 }, { class: "Angry", width: 90, height: 100 }]
  }, "Dhansiri ghat");
  if (!mood.scene.includes("a person")) throw new Error(mood.scene);
  if (mood.headline !== `${mood.scene} The faces look happy and angry.`) throw new Error(mood.headline);
  const oneFace = describeInference({ emotions: [{ class: "Sad", width: 110, height: 130 }] }, "Dhansiri ghat");
  const distantFace = describeInference({ emotions: [{ class: "Sad", width: 20, height: 24, confidence: 0.9 }] }, "Dhansiri ghat");
  if (distantFace.mood) throw new Error(distantFace.mood);
  const everyday = describeInference({
    predictions: [{ class: "person" }, { class: "cat" }, { class: "car" }],
    helmets: [{ class: "Without Helmet" }]
  }, "Dhansiri ghat", { mode: "normal" });
  if (/helmet|car/.test(everyday.scene) || !everyday.scene.includes("a person") || !everyday.scene.includes("a cat")) throw new Error(everyday.scene);
  if (everyday.cards.some((card) => card.id === "bikes" || card.id === "vehicles")) throw new Error(JSON.stringify(everyday.cards));
  const asCopy = JSON.stringify(SAY.as);
  if (asCopy.includes("আমি") || asCopy.includes("এবং") || asCopy.includes("দেখছি")) throw new Error("bengali in assamese copy");
  if (oneFace.headline !== "The face looks sad.") throw new Error(oneFace.headline);
  if (oneFace.mood !== "The face looks sad.") throw new Error(oneFace.mood);
  const counted = describeInference({
    count: 1,
    predictions: [{ class: "person" }],
    emotions: [{ class: "Happy" }]
  }, "Dhansiri ghat");
  if (counted.spoken.includes("objects")) throw new Error(counted.spoken);

  const image = describeInference({ count: 1, frame: { type: "base64", value: "xxxx" } }, "Dhansiri ghat");
  if (!image.spoken.includes("1 object")) throw new Error(image.spoken);

  const empty = describeInference({}, "Dhansiri ghat");
  if (empty.headline !== "No inference yet.") throw new Error(empty.headline);

  const wrapped = inferencePayload({
    serialized_output_data: { count: 2 },
    video_metadata: { frame_id: 480 },
    errors: []
  });
  const wrappedLine = describeInference(wrapped, "Dhansiri ghat");
  if (wrappedLine.spoken !== "Dhansiri ghat. 2 objects in frame.") throw new Error(wrappedLine.spoken);
  if (wrappedLine.spoken.includes("480")) throw new Error(wrappedLine.spoken);

  const gzip = Uint8Array.from("1f8b0800000000000013ab564ace2fcd2b51b232aa05006a31f6f10b000000".match(/../g), (byte) => parseInt(byte, 16));
  const frame = new ArrayBuffer(12 + gzip.length);
  new DataView(frame).setUint32(8, 1, true);
  new Uint8Array(frame, 12).set(gzip);
  const decoded = await decodeInferenceMessage(frame);
  if (decoded.count !== 2) throw new Error(JSON.stringify(decoded));

  const page = describeInference({
    predictions: [{ class: "book" }],
    text: "Civic Lens\nWard office"
  }, "Dhansiri ghat");
  if (!page.headline.includes("a book") || !page.headline.endsWith(". It reads: Civic Lens Ward office.")) throw new Error(page.headline);

  const card = describeInference({ text: ["Hello", "from the card"] }, "Dhansiri ghat");
  if (card.headline !== "It reads: Hello from the card.") throw new Error(card.headline);

  const noise = describeInference({ text: "a1" }, "Dhansiri ghat");
  if (noise.spoken.includes("reads")) throw new Error(noise.spoken);
  const blip = describeInference({ text: "Raino" }, "Dhansiri ghat");
  if (blip.spoken.includes("reads")) throw new Error(blip.spoken);

  const first = speechLine(false, "Dhansiri ghat", "I see a person and a bed.");
  const later = speechLine(true, "Dhansiri ghat", "I see a refrigerator.");
  if (first !== "Dhansiri ghat. I see a person and a bed.") throw new Error(first);
  if (later !== "I see a refrigerator.") throw new Error(later);

  const roomBrief = describeInference({ predictions: [{ class: "person" }, { class: "bed" }] });
  const passage = "Civic Lens Ward office is open today and the clerk is in.";
  const pageBrief = describeInference({
    predictions: [{ class: "person" }, { class: "bed" }],
    text: passage
  });
  if (pageBrief.reading !== passage) throw new Error(pageBrief.reading);
  const longPage = Array.from({ length: 20 }, (_, index) => `word${index}`).join(" ");
  const longBrief = describeInference({ text: longPage });
  if (longBrief.reading !== longPage) throw new Error(longBrief.reading);

  let plan = nextLines({}, roomBrief);
  if (plan.lines.map((line) => line.text).join("|") !== roomBrief.scene) throw new Error(plan.lines.map((line) => line.text).join("|"));
  plan = nextLines(plan.memory, roomBrief);
  if (plan.lines.length) throw new Error("scene repeated");
  const faceBrief = describeInference({
    predictions: [{ class: "person" }, { class: "bed" }],
    emotions: [{ class: "Happy", width: 120, height: 140 }]
  });
  plan = nextLines(plan.memory, faceBrief);
  if (plan.lines.map((line) => line.text).join("|") !== "The face looks happy.") throw new Error(plan.lines.map((line) => line.text).join("|"));
  plan = nextLines(plan.memory, faceBrief);
  if (plan.lines.length) throw new Error("mood repeated");
  plan = nextLines(plan.memory, roomBrief);
  if (plan.lines.length) throw new Error("scene repeated");
  plan = nextLines(plan.memory, pageBrief);
  if (plan.lines.length) throw new Error("page spoken before it settled");
  plan = nextLines(plan.memory, pageBrief);
  const spokenPage = plan.lines.map((line) => line.text).join(" ");
  if (plan.lines.some((line) => line.kind === "scene")) throw new Error(spokenPage);
  if (!spokenPage.startsWith("It reads:")) throw new Error(spokenPage);
  if (!spokenPage.includes("clerk is in.")) throw new Error(spokenPage);
  plan = nextLines(plan.memory, pageBrief);
  if (plan.lines.length) throw new Error("page repeated");
  plan = nextLines(plan.memory, longBrief);
  plan = nextLines(plan.memory, longBrief);
  const spokenLong = plan.lines.map((line) => line.text).join(" ");
  if (!spokenLong.includes("word19")) throw new Error(spokenLong);
  if (plan.lines.length < 2) throw new Error("long page had no pause");

  console.log("briefing ok");
}

if (typeof process !== "undefined" && process.argv?.[1]?.endsWith("briefing.js")) {
  checkBriefing().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
