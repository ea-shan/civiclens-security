const MAX_SESSIONS = 200;
const MAX_ENTRIES = 500;
const MAX_SAMPLES = 240;

const clip = (value, max) => String(value ?? '').slice(0, max);
const iso = (value) => (typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value : null);

function cleanList(list, map, max) {
  return (Array.isArray(list) ? list : []).slice(-max).map(map).filter(Boolean);
}

export function cleanSession(input, user) {
  if (!input || typeof input !== 'object') return null;
  const id = clip(input.id, 80);
  if (!/^session-[\w.-]{8,70}$/.test(id)) return null;
  const startedAt = iso(input.startedAt);
  if (!startedAt) return null;
  return {
    id,
    user,
    place: clip(input.place, 80),
    district: 'Golaghat',
    startedAt,
    endedAt: iso(input.endedAt),
    lang: ['en', 'hi', 'as'].includes(input.lang) ? input.lang : 'en',
    position: input.position && Number.isFinite(input.position.lat) && Number.isFinite(input.position.lng)
      ? { lat: input.position.lat, lng: input.position.lng }
      : null,
    transcript: cleanList(input.transcript, (item) => item && typeof item === 'object' ? {
      at: iso(item.at) || startedAt,
      lang: ['en', 'hi', 'as'].includes(item.lang) ? item.lang : 'en',
      kind: clip(item.kind, 20),
      line: clip(item.line, 400)
    } : null, MAX_ENTRIES),
    wrong: cleanList(input.wrong, (item) => item && typeof item === 'object' ? {
      at: iso(item.at) || startedAt,
      name: clip(item.name, 80),
      marked: Boolean(item.marked)
    } : null, MAX_ENTRIES),
    samples: cleanList(input.samples, (item) => item && typeof item === 'object' ? {
      at: Number.isFinite(item.at) ? item.at : Date.parse(item.at) || Date.now(),
      density: Math.min(100, Math.max(0, Number(item.density) || 0)),
      risk: Math.min(100, Math.max(0, Number(item.risk) || 0)),
      vehicles: Math.min(1000, Math.max(0, Number(item.vehicles) || 0)),
      people: Math.min(5000, Math.max(0, Number(item.people) || 0)),
      helmetOn: Math.min(100, Math.max(0, Number(item.helmetOn) || 0)),
      helmetOff: Math.min(100, Math.max(0, Number(item.helmetOff) || 0))
    } : null, MAX_SAMPLES)
  };
}

export function createSessions(document) {
  if (!Array.isArray(document.value)) document.save([]);
  const list = document.value;
  return {
    list(user, admin = false) {
      return list.filter((item) => admin || item.user === user).slice(0, MAX_SESSIONS);
    },
    get(id, user, admin = false) {
      return list.find((item) => item.id === id && (admin || item.user === user)) || null;
    },
    save(session) {
      const index = list.findIndex((item) => item.id === session.id && item.user === session.user);
      if (index >= 0) list[index] = session;
      else list.unshift(session);
      if (list.length > MAX_SESSIONS) list.length = MAX_SESSIONS;
      document.save(list);
      return session;
    }
  };
}

export function nearestSample(session, at) {
  const when = typeof at === 'number' ? at : Date.parse(at);
  if (!session?.samples?.length || !Number.isFinite(when)) return null;
  return session.samples.reduce((best, item) => (Math.abs(item.at - when) < Math.abs(best.at - when) ? item : best));
}
