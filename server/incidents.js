import { randomUUID } from 'node:crypto';
import { ACK_SECONDS, INCIDENT_TYPES, SEVERITIES } from './agencies.js';
import { isCoordinate } from './sites.js';

const MAX_INCIDENTS = 2000;
const MAX_VEHICLES = 30;
const MERGE_MS = 10 * 60 * 1000;
const OPEN = new Set(['new', 'acknowledged', 'dispatched']);
export const NEXT = {
  new: ['acknowledged', 'dismissed'],
  acknowledged: ['resolved', 'dismissed'],
  dispatched: ['resolved'],
  resolved: [],
  dismissed: []
};

const clip = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const cleanPlate = (value) => {
  const plate = clip(value, 20).toUpperCase().replace(/[^A-Z0-9]/g, '');
  return /^(?=.*\d)[A-Z0-9]{5,11}$/.test(plate) ? plate : null;
};
const unit = (value) => (Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : null);

export function createIncidents(document, { sites, onChange = () => {}, now = () => Date.now() }) {
  const list = document.value;
  const find = (id) => list.find((item) => item.id === id);
  const commit = (incident) => {
    incident.updatedAt = new Date(now()).toISOString();
    document.save();
    onChange(incident);
    return incident;
  };
  const note = (incident, by, action, text = '') => {
    incident.timeline.push({ at: new Date(now()).toISOString(), by, action, ...(text ? { note: text } : {}) });
    if (incident.timeline.length > 200) incident.timeline.splice(1, 1);
  };

  /** Adds what the camera knows about a vehicle, or updates it. What a person has checked stays as they left it. */
  function putVehicle(incident, input) {
    const key = clip(input?.key, 100);
    if (!key) return null;
    incident.vehicles ||= [];
    let vehicle = incident.vehicles.find((item) => item.key === key);
    if (!vehicle) {
      if (incident.vehicles.length >= MAX_VEHICLES) return null;
      vehicle = { id: randomUUID(), key, hasPicture: false, seenAt: new Date(now()).toISOString() };
      incident.vehicles.push(vehicle);
    }
    const plate = input.status === 'read' ? cleanPlate(input.plate) : null;
    vehicle.kind = clip(input.kind, 40) || 'vehicle';
    vehicle.machine = { plate, frames: Number.isInteger(input.frames) ? Math.min(1e6, Math.max(0, input.frames)) : 0, confidence: unit(input.confidence), reason: plate ? '' : clip(input.reason, 80) };
    if (!vehicle.checkedBy) Object.assign(vehicle, { status: plate ? 'read' : 'unclear', plate });
    return vehicle;
  }

  function nextRef() {
    // The day in India, where the control room is.
    const day = new Date(now() + 5.5 * 3600000).toISOString().slice(0, 10).replaceAll('-', '');
    const today = list.filter((item) => item.ref.startsWith(`CL-${day}`)).map((item) => Number(item.ref.slice(-4)));
    return `CL-${day}-${String(Math.max(0, ...today) + 1).padStart(4, '0')}`;
  }

  return {
    list: () => list,
    find,
    /** Opens an incident, or adds to the open one of the same kind at the same place. */
    report(input, by) {
      const kind = INCIDENT_TYPES[input?.type];
      const site = sites().find((item) => item.id === input?.siteId);
      if (!kind || !site) return { error: 'Need a known incident type and site' };
      const source = ['ai', 'scene-check'].includes(input.source) ? input.source : 'operator';
      const confidence = unit(input.confidence);
      const position = isCoordinate(input.position?.lat, input.position?.lng)
        ? { lat: input.position.lat, lng: input.position.lng, accuracyM: Number.isFinite(input.position.accuracyM) ? Math.round(input.position.accuracyM) : null }
        : null;
      const stamp = new Date(now()).toISOString();
      const existing = source === 'operator' ? null : list.find((item) =>
        item.type === input.type && item.siteId === site.id && OPEN.has(item.status) && now() - Date.parse(item.lastSeenAt) < MERGE_MS);
      if (existing) {
        existing.sightings += 1;
        existing.lastSeenAt = stamp;
        if (confidence !== null) existing.confidence = Math.max(existing.confidence ?? 0, confidence);
        const vehicle = putVehicle(existing, input.vehicle);
        return { incident: commit(existing), merged: true, vehicleId: vehicle?.id ?? null };
      }
      const incident = {
        id: randomUUID(),
        ref: nextRef(),
        type: input.type,
        title: kind.title,
        severity: SEVERITIES.includes(input.severity) && source !== 'ai' ? input.severity : kind.severity,
        siteId: site.id,
        siteName: site.name,
        position: position || { lat: site.lat, lng: site.lng, accuracyM: null },
        positionSource: position ? 'device' : site.pin === 'surveyed' ? 'site' : 'approximate site',
        source,
        confidence,
        evidence: clip(input.evidence, 400),
        suggested: kind.agencies,
        status: 'new',
        escalated: false,
        sightings: 1,
        dispatches: [],
        vehicles: [],
        timeline: [],
        hasSnapshot: false,
        createdAt: stamp,
        lastSeenAt: stamp,
        updatedAt: stamp
      };
      note(incident, source === 'operator' ? by : `CivicLens AI (${by})`, 'opened', incident.evidence);
      list.unshift(incident);
      if (list.length > MAX_INCIDENTS) {
        const spare = list.findLastIndex((item) => !OPEN.has(item.status));
        if (spare > 0) list.splice(spare, 1);
      }
      const vehicle = source === 'ai' ? putVehicle(incident, input.vehicle) : null;
      return { incident: commit(incident), merged: false, vehicleId: vehicle?.id ?? null };
    },
    setStatus(id, status, by, text) {
      const incident = find(id);
      if (!incident) return { error: 'No such incident', code: 404 };
      if (!NEXT[incident.status].includes(status)) return { error: `A ${incident.status} incident cannot become ${status}`, code: 409 };
      incident.status = status;
      incident.escalated = false;
      if (status === 'acknowledged') incident.owner = by;
      note(incident, by, status, clip(text, 400));
      return { incident: commit(incident) };
    },
    addNote(id, by, text) {
      const incident = find(id);
      if (!incident) return { error: 'No such incident', code: 404 };
      const body = clip(text, 400);
      if (!body) return { error: 'Write a note first', code: 400 };
      note(incident, by, 'note', body);
      return { incident: commit(incident) };
    },
    addDispatch(incident, dispatch) {
      incident.dispatches.push(dispatch);
      const failed = dispatch.state === 'failed';
      // A message that did not arrive must leave the incident open and still able to escalate.
      if (!failed) {
        incident.status = 'dispatched';
        incident.escalated = false;
        incident.owner ||= dispatch.by;
      }
      note(incident, dispatch.by, failed ? 'dispatch failed' : 'dispatched', `${dispatch.agencyName}: ${dispatch.detail}`);
      return commit(incident);
    },
    addVehicle(id, input) {
      const incident = find(id);
      if (!incident) return { error: 'No such incident', code: 404 };
      const vehicle = putVehicle(incident, input);
      if (!vehicle) return { error: 'This vehicle cannot be added', code: 400 };
      return { incident: commit(incident), vehicleId: vehicle.id };
    },
    /** Records the plate a person read from the picture. An empty plate means they could not read it either. */
    checkPlate(id, vehicleId, by, text) {
      const incident = find(id);
      const vehicle = incident?.vehicles?.find((item) => item.id === vehicleId);
      if (!vehicle) return { error: 'No such vehicle', code: 404 };
      const empty = !clip(text, 20);
      const plate = cleanPlate(text);
      if (!empty && !plate) return { error: 'A number plate has 5 to 11 letters and numbers', code: 400 };
      Object.assign(vehicle, { plate, status: empty ? 'unclear' : 'checked', checkedBy: by, checkedAt: new Date(now()).toISOString() });
      note(incident, by, 'plate checked', empty ? `${vehicle.kind}: cannot be read` : `${vehicle.kind}: ${plate}`);
      return { incident: commit(incident) };
    },
    markPicture(incident, vehicle) {
      vehicle.hasPicture = true;
      vehicle.pictureAt = now();
      return commit(incident);
    },
    markSnapshot(incident) {
      incident.hasSnapshot = true;
      return commit(incident);
    },
    /** Raises alerts nobody has acknowledged in time. */
    escalate() {
      for (const incident of list) {
        if (incident.status !== 'new' || incident.escalated) continue;
        if (now() - Date.parse(incident.createdAt) < ACK_SECONDS[incident.severity] * 1000) continue;
        incident.escalated = true;
        note(incident, 'CivicLens', 'escalated', 'Nobody acknowledged this in time');
        commit(incident);
      }
    },
    /** Drops closed incidents past the retention period and returns the names of their pictures. */
    prune(days) {
      const limit = now() - days * 86400000;
      const gone = list.filter((item) => !OPEN.has(item.status) && Date.parse(item.updatedAt) < limit);
      if (gone.length) {
        const drop = new Set(gone);
        list.splice(0, list.length, ...list.filter((item) => !drop.has(item)));
        document.save();
      }
      return gone.flatMap((item) => [item.id, ...(item.vehicles || []).map((vehicle) => vehicle.id)]);
    }
  };
}
