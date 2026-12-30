// pin: "surveyed" is the place itself, from a public map. "approximate" is the town or area only,
// and stays flagged on the map until someone sets the real spot.
export const DEFAULT_SITES = [
  { id: 'dhansiri', name: 'Dhansiri ghat', area: 'Golaghat MB Ward 1', lat: 26.505, lng: 93.9535, pin: 'approximate' },
  { id: 'mission-road', name: 'Mission Road', area: 'Golaghat MB Ward 4', lat: 26.517, lng: 93.969, pin: 'approximate' },
  { id: 'circle-office', name: 'Circle Office', area: 'Golaghat MB Ward 8', lat: 26.514185, lng: 93.972742, pin: 'surveyed' },
  { id: 'debraj-roy', name: 'Debraj Roy College', area: 'Golaghat MB Ward 9', lat: 26.522404, lng: 93.976531, pin: 'surveyed' },
  { id: 'dergaon', name: 'Dergaon bazaar', area: 'Dergaon', lat: 26.71463, lng: 93.97019, pin: 'approximate' },
  { id: 'bokakhat', name: 'Bokakhat chariali', area: 'Bokakhat', lat: 26.64, lng: 93.6, pin: 'approximate' }
].map((site) => ({ ...site, capacity: 20, crowdLimit: 25 }));

export const isCoordinate = (lat, lng) =>
  Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;

/** Checks an edit from an administrator. Returns the changed fields, or a message. */
export function siteChange(body = {}) {
  const change = {};
  if (body.name !== undefined) {
    if (typeof body.name !== 'string' || !body.name.trim() || body.name.length > 60) return { error: 'Name must be 1 to 60 characters' };
    change.name = body.name.trim();
  }
  if (body.area !== undefined) {
    if (typeof body.area !== 'string' || body.area.length > 80) return { error: 'Area must be up to 80 characters' };
    change.area = body.area.trim();
  }
  if (body.lat !== undefined || body.lng !== undefined) {
    if (!isCoordinate(body.lat, body.lng)) return { error: 'Latitude and longitude are not valid' };
    Object.assign(change, { lat: body.lat, lng: body.lng, pin: 'surveyed' });
  }
  for (const [key, min, max] of [['capacity', 2, 500], ['crowdLimit', 3, 1000]]) {
    if (body[key] === undefined) continue;
    if (!Number.isInteger(body[key]) || body[key] < min || body[key] > max) return { error: `${key} must be a whole number from ${min} to ${max}` };
    change[key] = body[key];
  }
  if (!Object.keys(change).length) return { error: 'Nothing to change' };
  return { change };
}
