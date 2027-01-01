/**
 * Turns raw workflow output into what the control room acts on: one clean list of detections,
 * live scores, and alerts that are backed by several frames instead of a single lucky one.
 */
import { canonicalName, overcrowdedTotos } from "./briefing.js";
import { plateRows, VehicleLog } from "./plates.js";

// Road space each vehicle takes, in cars. CivicLens's own planning weights, not a survey.
export const CAR_UNITS = {
  car: 1, "auto rickshaw": 1, "e-rickshaw": 1, motorcycle: 0.5, bicycle: 0.5, bus: 3, truck: 3
};
const SPECIALIST_CLASS = { totos: "e-rickshaw", autos: "auto rickshaw" };
const COMMON = new Set([...Object.keys(CAR_UNITS), "person", "train", "boat"]);

export const RULES = {
  no_helmet: { label: "Rider without a helmet", detail: "Seen in at least 8 frames over 1 second", names: ["rider without a helmet"], frames: 8, ms: 1000, confidence: 0.55 },
  triple_riding: { label: "Three riders on one bike", detail: "Seen in at least 8 frames over 1 second", names: ["three riders"], frames: 8, ms: 1000, confidence: 0.6 },
  overcrowded: { label: "Overcrowded e-rickshaw", detail: "More than 5 people in one e-rickshaw for 3 seconds", names: ["overcrowded e-rickshaw"], frames: 8, ms: 3000, confidence: 0.5 },
  elephant: { label: "Elephant near the road", detail: "Seen for 1.5 seconds", names: ["elephant"], frames: 6, ms: 1500, confidence: 0.6 },
  cattle: { label: "Cattle on the road", detail: "Seen for 3 seconds", names: ["cow", "horse"], frames: 8, ms: 3000, confidence: 0.55 },
  congestion: { label: "Heavy congestion", detail: "Density at 80 or more for 20 seconds" },
  crowd: { label: "Large crowd", detail: "At or over the site's crowd limit for 15 seconds" },
  stopped_vehicle: { label: "Vehicle stopped in view", detail: "One vehicle still for 2 minutes. Off by default: parked vehicles trigger it" }
};
export const DEFAULT_RULES = Object.fromEntries(Object.keys(RULES).map((id) => [id, id !== "stopped_vehicle"]));

const WITH = "rider with a helmet";
const WITHOUT = "rider without a helmet";
const HEADS = new Set(["helmets", "helmets_close"]);
const LINKED = new Set(["motorcycle", "car", "bus", "truck"]);
// A bare head smaller than this is a guess: a helmet 10 pixels wide was called bare in testing.
const SMALL_HEAD = 16;
// The share of a bike's frames that must show a bare head before its rider is reported.
const BARE_SHARE = 0.6;
const TRACK_TTL_MS = 5000;
const REPEAT_MS = 5 * 60000;

function boxes(value, depth = 0) {
  if (!value || typeof value !== "object" || depth > 4) return [];
  if (Array.isArray(value)) {
    if (value.length && value.every((item) => typeof (item?.class ?? item?.class_name) === "string")) return value;
    return value.flatMap((item) => boxes(item, depth + 1));
  }
  return Object.values(value).flatMap((item) => boxes(item, depth + 1));
}

export function overlap(a, b) {
  const width = Math.min(a.x + a.width / 2, b.x + b.width / 2) - Math.max(a.x - a.width / 2, b.x - b.width / 2);
  const height = Math.min(a.y + a.height / 2, b.y + b.height / 2) - Math.max(a.y - a.height / 2, b.y - b.height / 2);
  if (!(width > 0 && height > 0)) return 0;
  const shared = width * height;
  return shared / (a.width * a.height + b.width * b.height - shared);
}

const center = (item, box) => Math.abs(item.x - box.x) <= box.width / 2 && Math.abs(item.y - box.y) <= box.height / 2;

/** The full picture and the zoomed-in pass both look for heads. Keeps one box for each head. */
function mergeHeads(found) {
  const heads = found.filter((item) => HEADS.has(item.source) && !(item.name === WITHOUT && Math.min(item.width, item.height) < SMALL_HEAD));
  // When the two passes disagree about one head, the helmet wins: nobody is accused on a split decision.
  heads.sort((a, b) => Number(b.name === WITH) - Number(a.name === WITH) || (b.confidence ?? 0) - (a.confidence ?? 0));
  const kept = [];
  for (const head of heads) if (!kept.some((other) => overlap(head, other) > 0.3)) kept.push(head);
  return [...found.filter((item) => !HEADS.has(item.source)), ...kept];
}

/** Ties heads, riders and plates to the tracked vehicle they belong to. */
function linkVehicles(found) {
  const vehicles = found.filter((item) => item.source === "predictions" && LINKED.has(item.name) && item.trackId > -1 && item.trackId !== null);
  for (const vehicle of vehicles) vehicle.vehicleId = vehicle.trackId;
  const bikes = vehicles.filter((item) => item.name === "motorcycle");
  for (const head of found) {
    if (!HEADS.has(head.source)) continue;
    const reach = (bike) => Math.hypot((head.x - bike.x) / bike.width, (head.y - (bike.y - bike.height * 0.6)) / bike.height);
    const [bike] = bikes.filter((item) => Math.abs(head.x - item.x) <= item.width * 0.8 && head.y < item.y && head.y > item.y - item.height * 1.6)
      .sort((a, b) => reach(a) - reach(b));
    // The detector for heads has no tracker of its own, so a head takes its motorcycle's track.
    if (bike) Object.assign(head, { vehicleId: bike.trackId, trackId: bike.trackId });
  }
  for (const group of found) {
    if (group.source !== "riders") continue;
    const [bike] = bikes.filter((item) => center(item, group)).sort((a, b) => overlap(group, b) - overlap(group, a));
    if (bike) group.vehicleId = bike.trackId;
  }
}

export function readDetections(payload) {
  let found = [];
  for (const [source, value] of Object.entries(payload || {})) {
    if (source === "plate_pictures") continue;
    for (const item of boxes(value)) {
      let name = canonicalName(item.class ?? item.class_name);
      // These models know one kind of vehicle, whatever their author called it.
      if (SPECIALIST_CLASS[source] && !COMMON.has(name)) name = SPECIALIST_CLASS[source];
      found.push({
        source, name,
        confidence: Number.isFinite(item.confidence) ? item.confidence : null,
        x: item.x, y: item.y, width: item.width, height: item.height,
        trackId: Number.isInteger(item.tracker_id) ? item.tracker_id : null
      });
    }
  }
  found = mergeHeads(found);
  linkVehicles(found);
  // The general model calls a rickshaw a car or truck. The specialist wins, so it is counted once.
  const drop = new Set();
  const special = found.filter((item) => SPECIALIST_CLASS[item.source]);
  for (const item of special) {
    for (const other of found) {
      if (other === item || drop.has(item) || drop.has(other) || !(other.name in CAR_UNITS)) continue;
      const rival = Boolean(SPECIALIST_CLASS[other.source]);
      if (rival && (other.confidence ?? 0) > (item.confidence ?? 0)) continue;
      if (other.source === item.source || overlap(item, other) < 0.5) continue;
      drop.add(other);
      item.vehicleId ??= other.vehicleId;
    }
  }
  return found.filter((item) => !drop.has(item));
}

export function readText(payload) {
  // Plates are left out on purpose. A raw reading is unverified, and this text is spoken and saved.
  const chunks = [payload?.text].flat(3).filter((item) => typeof item === "string" && item.trim());
  return chunks;
}

const round = (value) => Math.round(Math.min(100, Math.max(0, value)));

export class SceneEngine {
  constructor({ capacity = 20, crowdLimit = 25, rules = DEFAULT_RULES } = {}) {
    Object.assign(this, { capacity, crowdLimit, rules });
    this.reset();
  }

  reset() {
    this.tracks = new Map();
    this.arrivals = [];
    this.totals = new Map();
    this.since = new Map();
    this.repeats = new Map();
    this.loose = new Map();
    this.heads = new Map();
    this.log = new VehicleLog();
    this.smooth = null;
    this.lastAt = null;
  }

  /** Reads one frame. Returns detections, metrics, the risk breakdown and any new alerts. */
  read(payload, { now = Date.now(), ignored = new Set() } = {}) {
    const all = readDetections(payload);
    const detections = all.filter((item) => !ignored.has(item.name));
    const size = payload?.predictions?.image;
    const diagonal = Math.hypot(size?.width || 1280, size?.height || 720);

    const crowded = overcrowdedTotos(detections).map((toto) => ({ ...toto, name: "overcrowded e-rickshaw", source: "derived" }));
    const watched = [...detections, ...crowded];
    for (const item of watched) this.#follow(item, now);
    this.#inspect(payload, watched, now);
    for (const [key, track] of this.tracks) if (now - track.last > TRACK_TTL_MS) this.tracks.delete(key);

    const vehicles = detections.filter((item) => item.name in CAR_UNITS);
    const people = detections.filter((item) => item.name === "person").length;
    const units = vehicles.reduce((sum, item) => sum + CAR_UNITS[item.name], 0);
    const target = (units / this.capacity) * 100;
    // Three-second smoothing, so one missed frame does not swing the score.
    const step = this.lastAt === null ? 1 : 1 - Math.exp(-(now - this.lastAt) / 3000);
    this.smooth = this.smooth === null ? target : this.smooth + (target - this.smooth) * step;
    this.lastAt = now;
    this.arrivals = this.arrivals.filter((at) => now - at < 60000);

    const density = round(this.smooth);
    const scored = detections.filter((item) => item.confidence !== null);
    const alerts = this.#alerts({ now, density, people, diagonal });
    const active = [...this.tracks.values()].filter((track) => track.alerted && now - track.last < TRACK_TTL_MS);
    const breakdown = this.#risk(density, people, active);
    const confirmed = new Map();
    for (const track of active) {
      const row = confirmed.get(track.name) || { name: track.name, count: 0, confidence: 1 };
      confirmed.set(track.name, { ...row, count: row.count + 1, confidence: Math.min(row.confidence, track.sum / track.count) });
    }
    // A tracker that swaps IDs leaves two tracks for one rider, so never say more than are in view.
    for (const row of confirmed.values()) row.count = Math.min(row.count, Math.max(1, watched.filter((item) => item.name === row.name).length));
    return {
      detections,
      crowded,
      confirmed: [...confirmed.values()],
      hidden: all.length - detections.length,
      metrics: {
        density,
        risk: round(breakdown.reduce((sum, part) => sum + part.points, 0)),
        vehicles: vehicles.length,
        units: Math.round(units * 10) / 10,
        people,
        confidence: scored.length ? scored.reduce((sum, item) => sum + item.confidence, 0) / scored.length : 0,
        flow: this.arrivals.length,
        counted: [...this.totals.values()].reduce((sum, count) => sum + count, 0)
      },
      totals: [...this.totals].sort((a, b) => b[1] - a[1]),
      breakdown,
      alerts,
      vehicles: this.log.list()
    };
  }

  /** Adds this frame to what is known about each vehicle: helmets on or off, and its number plate. */
  #inspect(payload, watched, now) {
    const vehicles = watched.filter((item) => item.vehicleId !== undefined && item.name in CAR_UNITS);
    for (const item of vehicles) this.log.see(item, now);
    const bikes = new Map();
    for (const item of watched) {
      if (!HEADS.has(item.source) || item.vehicleId === undefined) continue;
      bikes.set(item.vehicleId, bikes.get(item.vehicleId) || item.name === WITHOUT);
    }
    for (const [id, bare] of bikes) {
      const entry = this.heads.get(id) || { seen: 0, bare: 0 };
      this.heads.set(id, { seen: entry.seen + 1, bare: entry.bare + Number(bare), last: now });
    }
    for (const [id, entry] of this.heads) if (now - entry.last > TRACK_TTL_MS) this.heads.delete(id);
    for (const row of plateRows(payload)) {
      const around = watched.filter((item) => item.name in CAR_UNITS && center(row, item));
      // A bike in front of a car shares its plate's spot in the picture. That frame cannot say whose plate it is.
      if (around.length === 1 && around[0].vehicleId !== undefined) this.log.plate(around[0].vehicleId, row, now);
    }
    this.log.forget(now);
  }

  #follow(item, now) {
    // -1 means the tracker has not confirmed this object yet.
    if (item.trackId === -1) return;
    const key = `${HEADS.has(item.source) ? "head" : item.source}:${item.name}:${item.trackId ?? "any"}`;
    const track = this.tracks.get(key) || { key, name: item.name, id: item.trackId, first: now, count: 0, sum: 0, x: item.x, y: item.y, counted: false, alerted: false };
    if (track.last !== now) track.count += 1, track.sum += item.confidence ?? 0.5;
    track.last = now;
    if (item.vehicleId !== undefined) track.vehicleId = item.vehicleId;
    Object.assign(track, { nowX: item.x, nowY: item.y });
    if (!track.counted && item.trackId !== null && item.name in CAR_UNITS && track.count >= 5) {
      track.counted = true;
      this.arrivals.push(now);
      this.totals.set(item.name, (this.totals.get(item.name) || 0) + 1);
    }
    this.tracks.set(key, track);
  }

  #held(id, on, now, ms) {
    if (!on) {
      this.since.delete(id);
      return false;
    }
    if (!this.since.has(id)) this.since.set(id, now);
    if (now - this.since.get(id) < ms || now - (this.repeats.get(id) ?? -Infinity) < REPEAT_MS) return false;
    this.repeats.set(id, now);
    return true;
  }

  #alerts({ now, density, people, diagonal }) {
    const alerts = [];
    for (const [type, rule] of Object.entries(RULES)) {
      if (!rule.names || !this.rules[type]) continue;
      for (const track of this.tracks.values()) {
        if (track.alerted || track.last !== now || !rule.names.includes(track.name)) continue;
        const mean = track.sum / track.count;
        if (track.count < rule.frames || now - track.first < rule.ms || mean < rule.confidence) continue;
        const heads = type === "no_helmet" && track.vehicleId !== undefined ? this.heads.get(track.vehicleId) : null;
        if (heads && heads.bare / heads.seen < BARE_SHARE) continue;
        track.alerted = true;
        // Without a tracker every sighting shares one key, so hold repeats back by time instead.
        if (track.id === null) {
          if (now - (this.loose.get(type) ?? -Infinity) < REPEAT_MS) continue;
          this.loose.set(type, now);
        }
        if (track.vehicleId !== undefined) this.log.violation(track.vehicleId, type);
        const seconds = ((now - track.first) / 1000).toFixed(1);
        alerts.push({
          type, confidence: mean,
          evidence: `${track.name}${track.id === null ? "" : `, track ${track.id}`}: ${track.count} frames over ${seconds} s, mean confidence ${Math.round(mean * 100)}%`,
          ...(track.vehicleId === undefined ? {} : { vehicle: this.log.describe(track.vehicleId) })
        });
      }
    }
    if (this.rules.congestion && this.#held("congestion", density >= 80, now, 20000)) {
      alerts.push({ type: "congestion", confidence: null, evidence: `Density ${density} of 100 for 20 seconds, against a site capacity of ${this.capacity} cars` });
    }
    if (this.rules.crowd && this.#held("crowd", people >= this.crowdLimit, now, 15000)) {
      alerts.push({ type: "crowd", confidence: null, evidence: `${people} people in view for 15 seconds. The site limit is ${this.crowdLimit}` });
    }
    if (this.rules.stopped_vehicle) {
      for (const track of this.tracks.values()) {
        if (track.stopped || track.id === null || !(track.name in CAR_UNITS)) continue;
        if (Math.hypot(track.nowX - track.x, track.nowY - track.y) > diagonal * 0.05) {
          Object.assign(track, { first: now, x: track.nowX, y: track.nowY });
          continue;
        }
        if (now - track.first < 120000) continue;
        track.stopped = true;
        alerts.push({ type: "stopped_vehicle", confidence: track.sum / track.count, evidence: `${track.name}, track ${track.id}: no movement for 2 minutes` });
      }
    }
    return alerts;
  }

  #risk(density, people, active) {
    const named = (...names) => active.filter((track) => names.includes(track.name)).length;
    const violations = named("rider without a helmet", "three riders", "overcrowded e-rickshaw");
    return [
      { label: "Traffic density", points: density * 0.4, detail: `${density} of 100` },
      { label: "Confirmed violations", points: Math.min(30, violations * 10), detail: `${violations} in the last 5 seconds` },
      { label: "Animals on the road", points: named("elephant") ? 40 : named("cow", "horse") ? 15 : 0, detail: named("elephant") ? "Elephant" : named("cow", "horse") ? "Cattle" : "None" },
      { label: "Crowding", points: Math.min(15, (people / this.crowdLimit) * 15), detail: `${people} of ${this.crowdLimit} people` }
    ];
  }
}

export const riskLevel = (score) => (score >= 75 ? "critical" : score >= 50 ? "high" : score >= 25 ? "medium" : "low");
export const RISK_WORD = { critical: "Severe", high: "High", medium: "Elevated", low: "Normal" };
