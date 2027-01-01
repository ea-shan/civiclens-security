/**
 * Number plates, read carefully. A wrong plate accuses the wrong person, so a plate counts as read only when it has
 * the shape of an Indian plate, every character is sure, and several frames of the same vehicle agree.
 * Everything else is "unclear", with the reason, and is never shown as a number.
 */
export const STATES = {
  AN: "Andaman and Nicobar", AP: "Andhra Pradesh", AR: "Arunachal Pradesh", AS: "Assam", BR: "Bihar", CG: "Chhattisgarh", CH: "Chandigarh",
  DD: "Dadra and Nagar Haveli and Daman and Diu", DL: "Delhi", DN: "Dadra and Nagar Haveli", GA: "Goa", GJ: "Gujarat", HP: "Himachal Pradesh",
  HR: "Haryana", JH: "Jharkhand", JK: "Jammu and Kashmir", KA: "Karnataka", KL: "Kerala", LA: "Ladakh", LD: "Lakshadweep", MH: "Maharashtra",
  ML: "Meghalaya", MN: "Manipur", MP: "Madhya Pradesh", MZ: "Mizoram", NL: "Nagaland", OD: "Odisha", OR: "Odisha", PB: "Punjab", PY: "Puducherry",
  RJ: "Rajasthan", SK: "Sikkim", TN: "Tamil Nadu", TR: "Tripura", TS: "Telangana", TG: "Telangana", UA: "Uttarakhand", UK: "Uttarakhand",
  UP: "Uttar Pradesh", WB: "West Bengal"
};
export const MIN_CHARACTER = 0.8;
export const MIN_FRAMES = 5;
export const MIN_SHARE = 0.8;
// Below this width the reader was wrong more often than right in tests on drawn plates.
const SMALL_PLATE = 70;
const KEEP_MS = 60000;
const MAX_VEHICLES = 200;

const ORDINARY = /^([A-Z]{2})(\d{1,2})([A-Z]{0,3})(\d{4})$/;
const BHARAT = /^(\d{2})BH(\d{4})([A-Z]{1,2})$/;

/** Splits a plate into its parts, or returns null when it does not have the shape of an Indian plate. */
export function parsePlate(text) {
  const plate = String(text ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const ordinary = plate.match(ORDINARY);
  if (ordinary && STATES[ordinary[1]]) return { plate, shown: ordinary.slice(1).filter(Boolean).join(" "), registered: STATES[ordinary[1]] };
  const bharat = plate.match(BHARAT);
  if (bharat) return { plate, shown: `${bharat[1]} BH ${bharat[2]} ${bharat[3]}`, registered: "Bharat series, any state" };
  return null;
}
export const showPlate = (text) => parsePlate(text)?.shown || String(text ?? "");

const list = (value) => (Array.isArray(value) ? value : []);

/** Joins the plate lists of one frame. The workflow sends one entry per plate in each, in the same order. */
export function plateRows(payload) {
  const found = list(payload?.plate_boxes?.predictions);
  const texts = list(payload?.plates);
  const scores = list(payload?.plate_scores);
  // If the lists do not line up, a text could land on another vehicle. Better to read nothing.
  if (!found.length || texts.length !== found.length || scores.length !== found.length) return [];
  const sharpness = list(payload.plate_sharpness);
  const pictures = list(payload.plate_pictures);
  return found.map((item, index) => {
    const text = typeof texts[index] === "string" ? texts[index].trim() : "";
    const sure = list(scores[index]).slice(0, text.length);
    return {
      text, x: item.x, y: item.y, width: item.width, height: item.height,
      confidence: text && sure.length === text.length && sure.every(Number.isFinite) ? Math.min(...sure) : 0,
      sharpness: sharpness.length === found.length && Number.isFinite(sharpness[index]) ? sharpness[index] : 0,
      picture: pictures.length === found.length && typeof pictures[index]?.value === "string" ? pictures[index].value : null
    };
  });
}

/** What is known about each vehicle in view: its kind, its violations and the plate its frames agree on. */
export class VehicleLog {
  constructor() { this.vehicles = new Map(); }

  see(item, now) {
    const entry = this.vehicles.get(item.vehicleId)
      || { id: item.vehicleId, first: now, violations: new Set(), votes: new Map(), accepted: 0, looks: 0, best: null };
    Object.assign(entry, { kind: item.name, last: now, box: { x: item.x, y: item.y, width: item.width, height: item.height } });
    this.vehicles.set(item.vehicleId, entry);
  }

  violation(id, type) { this.vehicles.get(id)?.violations.add(type); }

  plate(id, row, now) {
    const entry = this.vehicles.get(id);
    if (!entry || entry.plateAt === now) return;
    entry.plateAt = now;
    entry.looks += 1;
    // Sharpness times width: a big soft plate and a tiny crisp one are both hard to read.
    const quality = (row.sharpness || 1) * row.width;
    if (!entry.best || quality > entry.best.quality) entry.best = { quality, width: row.width, picture: row.picture };
    const parsed = parsePlate(row.text);
    if (!parsed || row.confidence < MIN_CHARACTER) return;
    entry.accepted += 1;
    const vote = entry.votes.get(parsed.plate) || { count: 0, sum: 0 };
    vote.count += 1;
    vote.sum += row.confidence;
    entry.votes.set(parsed.plate, vote);
  }

  describe(id) {
    const entry = this.vehicles.get(id);
    if (!entry) return null;
    const base = { id, kind: entry.kind, violations: [...entry.violations], last: entry.last, box: entry.box, picture: entry.best?.picture || null };
    const [plate, vote] = [...entry.votes].sort((a, b) => b[1].count - a[1].count)[0] || [];
    if (vote && vote.count >= MIN_FRAMES && vote.count / entry.accepted >= MIN_SHARE) {
      return { ...base, status: "read", plate, frames: vote.count, confidence: vote.sum / vote.count, reason: "" };
    }
    const reason = !entry.looks ? "No plate in view"
      : entry.best.width < SMALL_PLATE ? `Too small to read, ${Math.round(entry.best.width)} pixels wide`
        : entry.votes.size > 1 ? "Frames disagree" : vote ? "Not enough clear frames yet" : "Too blurred to read";
    return { ...base, status: entry.looks ? "unclear" : "none", plate: null, frames: entry.looks, confidence: null, reason };
  }

  list() {
    return [...this.vehicles.keys()].map((id) => this.describe(id))
      .sort((a, b) => b.violations.length - a.violations.length || b.last - a.last);
  }

  forget(now) {
    for (const [id, entry] of this.vehicles) if (now - entry.last > KEEP_MS) this.vehicles.delete(id);
    for (const id of this.vehicles.keys()) {
      if (this.vehicles.size <= MAX_VEHICLES) break;
      this.vehicles.delete(id);
    }
  }
}
