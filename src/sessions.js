const KEY = "civiclens.sessions";
const MAX_SESSIONS = 20;
const MAX_ENTRIES = 500;

// ponytail: localStorage on this device only (about 5 MB). A server table is the upgrade once sessions must be shared.
export function loadSessions(storage = globalThis.localStorage) {
  try {
    const saved = JSON.parse(storage?.getItem(KEY) || "[]");
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

export function saveSession(session, storage = globalThis.localStorage) {
  const all = [session, ...loadSessions(storage).filter((item) => item.id !== session.id)].slice(0, MAX_SESSIONS);
  for (let keep = all.length; keep > 0; keep = Math.floor(keep / 2)) {
    try {
      storage?.setItem(KEY, JSON.stringify(all.slice(0, keep)));
      return all.slice(0, keep);
    } catch {
      // Storage full: retry with fewer old sessions.
    }
  }
  return [];
}

export function newSession(place, lang, now = new Date()) {
  return {
    id: `session-${now.toISOString().replace(/[:.]/g, "-")}`,
    place,
    district: "Golaghat",
    startedAt: now.toISOString(),
    endedAt: null,
    lang,
    position: null,
    transcript: [],
    wrong: [],
    samples: []
  };
}

export function record(session, list, entry) {
  session[list].push(entry);
  if (session[list].length > MAX_ENTRIES) session[list].shift();
}

function checkSessions() {
  const store = new Map();
  const storage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
  const session = newSession("Dhansiri ghat", "as", new Date("2026-12-09T10:00:00Z"));
  for (let index = 0; index < MAX_ENTRIES + 3; index += 1) record(session, "transcript", { line: `line ${index}` });
  if (session.transcript.length !== MAX_ENTRIES || session.transcript[0].line !== "line 3") throw new Error("cap");
  saveSession(session, storage);
  saveSession({ ...session, endedAt: "2026-12-09T10:05:00Z" }, storage);
  const saved = loadSessions(storage);
  if (saved.length !== 1 || saved[0].endedAt !== "2026-12-09T10:05:00Z") throw new Error(JSON.stringify(saved.map((item) => item.id)));
  store.set(KEY, "not json");
  if (loadSessions(storage).length !== 0) throw new Error("bad json");
  let writes = 0;
  const tight = { getItem: () => null, setItem: (key, value) => { writes += 1; if (value.length > 2000) throw new Error("quota"); } };
  if (!saveSession(newSession("x", "en"), tight).length || writes < 1) throw new Error("quota retry");
  console.log("sessions ok");
}

if (typeof process !== "undefined" && process.argv?.[1]?.endsWith("sessions.js")) checkSessions();
