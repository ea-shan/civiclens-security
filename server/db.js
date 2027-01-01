import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { DEFAULT_SITES } from './sites.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATIONS = path.join(ROOT, 'migrations');

export function dbConfigured(config) {
  return Boolean(config?.dbHost && config?.dbName && config?.dbUser);
}

export function createPool(config) {
  const local = ['localhost', '127.0.0.1'].includes(config.dbHost);
  return new pg.Pool({
    host: config.dbHost,
    port: config.dbPort,
    database: config.dbName,
    user: config.dbUser,
    password: config.dbPassword,
    ssl: local ? false : { rejectUnauthorized: false },
    connectionTimeoutMillis: 10000,
    max: 8
  });
}

export async function migrate(pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);
  const files = readdirSync(MIGRATIONS).filter((name) => name.endsWith('.sql')).sort();
  for (const file of files) {
    const done = await pool.query('SELECT 1 FROM schema_migrations WHERE id = $1', [file]);
    if (done.rowCount) continue;
    const sql = readFileSync(path.join(MIGRATIONS, file), 'utf8');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (id) VALUES ($1)', [file]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}

function memoryDoc(initial, persist) {
  let value = initial;
  let durable = true;
  let timer = null;
  let writing = Promise.resolve();
  const flush = () => {
    clearTimeout(timer);
    timer = null;
    writing = writing.then(() => persist(value)).then(() => { durable = true; }).catch((error) => {
      if (durable) console.error(`[DB] Cannot save: ${error.message}`);
      durable = false;
    });
    return writing;
  };
  return {
    get value() { return value; },
    get durable() { return durable; },
    save(next = value) {
      value = next;
      timer ||= setTimeout(flush, 200);
    },
    flush
  };
}

/**
 * Writes only what this process changed. Another copy of CivicLens, such as a preview deployment or the old version
 * during a deploy, can share the database, so a record this process has never seen is not one to delete.
 */
export function changesOnly(loaded, write, key = (item) => item.id) {
  const shot = (items) => new Map(items.map((item) => [key(item), JSON.stringify(item)]));
  let known = shot(loaded);
  return async (items) => {
    const next = shot(items);
    const changed = items.filter((item) => known.get(key(item)) !== next.get(key(item)));
    const removed = [...known.keys()].filter((id) => !next.has(id));
    if (!changed.length && !removed.length) return;
    await write(changed, removed, (id) => !known.has(id));
    // Only after the write worked, so a failed save is tried again in full.
    known = next;
  };
}

/** The same for a log that only grows: adds the new rows and leaves the others. */
function newOnly(loaded, write) {
  const known = new WeakSet(loaded);
  return async (rows) => {
    const added = rows.filter((row) => !known.has(row));
    if (!added.length) return;
    await write(added);
    for (const row of added) known.add(row);
  };
}

function readJson(dir, name, fallback) {
  try {
    return JSON.parse(readFileSync(path.join(dir, `${name}.json`), 'utf8'));
  } catch {
    return fallback;
  }
}

async function loadSites(pool) {
  const { rows } = await pool.query('SELECT id, name, area, lat, lng, pin, capacity, crowd_limit AS "crowdLimit" FROM sites ORDER BY id');
  return rows;
}

async function saveSites(pool, sites) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const site of sites) {
      await client.query(
        `INSERT INTO sites (id, name, area, lat, lng, pin, capacity, crowd_limit, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now())
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, area = EXCLUDED.area, lat = EXCLUDED.lat, lng = EXCLUDED.lng,
           pin = EXCLUDED.pin, capacity = EXCLUDED.capacity, crowd_limit = EXCLUDED.crowd_limit, updated_at = now()`,
        [site.id, site.name, site.area, site.lat, site.lng, site.pin, site.capacity, site.crowdLimit]
      );
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function loadIncidents(pool) {
  const { rows } = await pool.query('SELECT * FROM incidents ORDER BY created_at DESC');
  const timeline = await pool.query('SELECT incident_id, at, by_name, action, note FROM incident_timeline ORDER BY at, id');
  const dispatches = await pool.query('SELECT * FROM incident_dispatches ORDER BY at');
  const notes = new Map();
  const sent = new Map();
  for (const row of timeline.rows) {
    const list = notes.get(row.incident_id) || [];
    list.push({ at: row.at.toISOString(), by: row.by_name, action: row.action, ...(row.note ? { note: row.note } : {}) });
    notes.set(row.incident_id, list);
  }
  for (const row of dispatches.rows) {
    const list = sent.get(row.incident_id) || [];
    list.push({ id: row.id, at: row.at.toISOString(), by: row.by_name, agency: row.agency, agencyName: row.agency_name, state: row.state, detail: row.detail });
    sent.set(row.incident_id, list);
  }
  return rows.map((row) => ({
    id: row.id,
    ref: row.ref,
    type: row.type,
    title: row.title,
    severity: row.severity,
    siteId: row.site_id,
    siteName: row.site_name,
    position: { lat: row.lat, lng: row.lng, accuracyM: row.accuracy_m },
    positionSource: row.position_source,
    source: row.source,
    confidence: row.confidence,
    evidence: row.evidence,
    suggested: row.suggested || [],
    status: row.status,
    escalated: row.escalated,
    sightings: row.sightings,
    dispatches: sent.get(row.id) || [],
    vehicles: row.vehicles || [],
    timeline: notes.get(row.id) || [],
    hasSnapshot: row.has_snapshot,
    createdAt: row.created_at.toISOString(),
    lastSeenAt: row.last_seen_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    ...(row.owner ? { owner: row.owner } : {})
  }));
}

/** Two copies can hand out the same reference on the same day. The one saved second takes the next free number. */
async function freeRef(client, item) {
  const taken = await client.query('SELECT 1 FROM incidents WHERE ref = $1 AND id <> $2', [item.ref, item.id]);
  if (!taken.rowCount) return;
  const day = item.ref.slice(0, -4);
  const { rows } = await client.query('SELECT max(right(ref, 4)::int) AS last FROM incidents WHERE left(ref, -4) = $1', [day]);
  item.ref = `${day}${String(rows[0].last + 1).padStart(4, '0')}`;
}

async function saveIncidents(pool, incidents, removed = [], isNew = () => true) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // One copy saves at a time, so a reference cannot be taken between the check and the insert.
    await client.query("SELECT pg_advisory_xact_lock(hashtext('civiclens.incidents'))");
    if (removed.length) await client.query('DELETE FROM incidents WHERE id = ANY($1::uuid[])', [removed]);
    for (const item of incidents) {
      if (isNew(item.id)) await freeRef(client, item);
      await client.query(
        `INSERT INTO incidents (id, ref, type, title, severity, site_id, site_name, lat, lng, accuracy_m, position_source, source,
           confidence, evidence, suggested, status, escalated, sightings, has_snapshot, owner, created_at, last_seen_at, updated_at, vehicles)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)
         ON CONFLICT (id) DO UPDATE SET ref = EXCLUDED.ref, type = EXCLUDED.type, title = EXCLUDED.title, severity = EXCLUDED.severity,
           site_id = EXCLUDED.site_id, site_name = EXCLUDED.site_name, lat = EXCLUDED.lat, lng = EXCLUDED.lng, accuracy_m = EXCLUDED.accuracy_m,
           position_source = EXCLUDED.position_source, source = EXCLUDED.source, confidence = EXCLUDED.confidence, evidence = EXCLUDED.evidence,
           suggested = EXCLUDED.suggested, status = EXCLUDED.status, escalated = EXCLUDED.escalated, sightings = EXCLUDED.sightings,
           has_snapshot = EXCLUDED.has_snapshot, owner = EXCLUDED.owner, last_seen_at = EXCLUDED.last_seen_at, updated_at = EXCLUDED.updated_at, vehicles = EXCLUDED.vehicles`,
        [item.id, item.ref, item.type, item.title, item.severity, item.siteId, item.siteName, item.position.lat, item.position.lng,
          item.position.accuracyM, item.positionSource, item.source, item.confidence, item.evidence || '', item.suggested || [],
          item.status, item.escalated, item.sightings, item.hasSnapshot, item.owner || null, item.createdAt, item.lastSeenAt, item.updatedAt,
          JSON.stringify(item.vehicles || [])]
      );
      await client.query('DELETE FROM incident_timeline WHERE incident_id = $1', [item.id]);
      await client.query('DELETE FROM incident_dispatches WHERE incident_id = $1', [item.id]);
      const timeline = item.timeline || [];
      if (timeline.length) {
        await client.query(
          `INSERT INTO incident_timeline (incident_id, at, by_name, action, note)
           SELECT $1, * FROM unnest($2::timestamptz[], $3::text[], $4::text[], $5::text[])`,
          [item.id, timeline.map((event) => event.at), timeline.map((event) => event.by), timeline.map((event) => event.action), timeline.map((event) => event.note || null)]
        );
      }
      const dispatches = item.dispatches || [];
      if (dispatches.length) {
        await client.query(
          `INSERT INTO incident_dispatches (id, incident_id, at, by_name, agency, agency_name, state, detail)
           SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::timestamptz[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[])`,
          [dispatches.map((row) => row.id), dispatches.map(() => item.id), dispatches.map((row) => row.at), dispatches.map((row) => row.by),
            dispatches.map((row) => row.agency), dispatches.map((row) => row.agencyName), dispatches.map((row) => row.state), dispatches.map((row) => row.detail)]
        );
      }
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function loadSessions(pool) {
  const { rows } = await pool.query('SELECT * FROM sessions ORDER BY started_at DESC');
  const transcripts = await pool.query('SELECT * FROM session_transcripts ORDER BY at, id');
  const wrongs = await pool.query('SELECT * FROM session_wrongs ORDER BY at, id');
  const samples = await pool.query('SELECT * FROM session_samples ORDER BY at, id');
  const group = (list, key) => {
    const map = new Map();
    for (const row of list) {
      const items = map.get(row[key]) || [];
      items.push(row);
      map.set(row[key], items);
    }
    return map;
  };
  const t = group(transcripts.rows, 'session_id');
  const w = group(wrongs.rows, 'session_id');
  const s = group(samples.rows, 'session_id');
  return rows.map((row) => ({
    id: row.id,
    user: row.user_name,
    place: row.place,
    district: row.district,
    startedAt: row.started_at.toISOString(),
    endedAt: row.ended_at ? row.ended_at.toISOString() : null,
    lang: row.lang,
    position: row.lat == null ? null : { lat: row.lat, lng: row.lng },
    transcript: (t.get(row.id) || []).map((item) => ({ at: item.at.toISOString(), lang: item.lang, kind: item.kind, line: item.line })),
    wrong: (w.get(row.id) || []).map((item) => ({ at: item.at.toISOString(), name: item.name, marked: item.marked })),
    samples: (s.get(row.id) || []).map((item) => ({
      at: item.at.getTime(), density: item.density, risk: item.risk, vehicles: item.vehicles, people: item.people,
      helmetOn: item.helmet_on, helmetOff: item.helmet_off
    }))
  }));
}

async function saveSessions(pool, sessions, removed = []) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (removed.length) await client.query('DELETE FROM sessions WHERE id = ANY($1::text[])', [removed]);
    for (const item of sessions) {
      await client.query(
        `INSERT INTO sessions (id, user_name, place, district, started_at, ended_at, lang, lat, lng)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (id) DO UPDATE SET user_name = EXCLUDED.user_name, place = EXCLUDED.place, district = EXCLUDED.district,
           started_at = EXCLUDED.started_at, ended_at = EXCLUDED.ended_at, lang = EXCLUDED.lang, lat = EXCLUDED.lat, lng = EXCLUDED.lng`,
        [item.id, item.user, item.place, item.district || 'Golaghat', item.startedAt, item.endedAt, item.lang, item.position?.lat ?? null, item.position?.lng ?? null]
      );
      await client.query('DELETE FROM session_transcripts WHERE session_id = $1', [item.id]);
      await client.query('DELETE FROM session_wrongs WHERE session_id = $1', [item.id]);
      await client.query('DELETE FROM session_samples WHERE session_id = $1', [item.id]);
      const transcript = item.transcript || [];
      if (transcript.length) {
        await client.query(
          `INSERT INTO session_transcripts (session_id, at, lang, kind, line)
           SELECT $1, * FROM unnest($2::timestamptz[], $3::text[], $4::text[], $5::text[])`,
          [item.id, transcript.map((line) => line.at), transcript.map((line) => line.lang), transcript.map((line) => line.kind), transcript.map((line) => line.line)]
        );
      }
      const wrong = item.wrong || [];
      if (wrong.length) {
        await client.query(
          `INSERT INTO session_wrongs (session_id, at, name, marked)
           SELECT $1, * FROM unnest($2::timestamptz[], $3::text[], $4::boolean[])`,
          [item.id, wrong.map((mark) => mark.at), wrong.map((mark) => mark.name), wrong.map((mark) => mark.marked)]
        );
      }
      const samples = item.samples || [];
      if (samples.length) {
        await client.query(
          `INSERT INTO session_samples (session_id, at, density, risk, vehicles, people, helmet_on, helmet_off)
           SELECT $1, * FROM unnest($2::timestamptz[], $3::float8[], $4::float8[], $5::float8[], $6::float8[], $7::float8[], $8::float8[])`,
          [item.id, samples.map((sample) => new Date(sample.at).toISOString()), samples.map((sample) => sample.density), samples.map((sample) => sample.risk),
            samples.map((sample) => sample.vehicles), samples.map((sample) => sample.people), samples.map((sample) => sample.helmetOn), samples.map((sample) => sample.helmetOff)]
        );
      }
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function loadInferences(pool) {
  const { rows } = await pool.query('SELECT at, site_id, by_name, mode, metrics, detections, helmet FROM inferences ORDER BY at DESC LIMIT 400');
  return rows.reverse().map((row) => ({
    at: row.at.getTime(),
    siteId: row.site_id,
    by: row.by_name,
    mode: row.mode === 'everyday' || row.mode === 'traffic' ? row.mode : 'unknown',
    metrics: row.metrics,
    detections: row.detections,
    helmet: row.helmet
  }));
}

async function saveInferences(pool, snaps) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const rows = snaps.slice(-400);
    if (rows.length) {
      await client.query(
        `INSERT INTO inferences (at, site_id, by_name, mode, metrics, detections, helmet)
         SELECT * FROM unnest($1::timestamptz[], $2::text[], $3::text[], $4::text[], $5::jsonb[], $6::jsonb[], $7::jsonb[])`,
        [rows.map((item) => new Date(item.at).toISOString()), rows.map((item) => item.siteId), rows.map((item) => item.by),
          rows.map((item) => item.mode === 'everyday' || item.mode === 'traffic' ? item.mode : 'unknown'),
          rows.map((item) => item.metrics), rows.map((item) => item.detections), rows.map((item) => item.helmet)]
      );
    }
    await client.query('DELETE FROM inferences WHERE id IN (SELECT id FROM inferences ORDER BY at DESC, id DESC OFFSET 400)');
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function loadUsage(pool) {
  const { rows } = await pool.query('SELECT at, provider, action, user_name, ok, units, detail FROM api_usage ORDER BY at DESC LIMIT 5000');
  return rows.reverse().map((row) => ({
    at: row.at.toISOString(), provider: row.provider, action: row.action, user: row.user_name, ok: row.ok, units: row.units, detail: row.detail || ''
  }));
}

async function saveUsage(pool, rows) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const keep = rows.slice(-5000);
    if (keep.length) {
      await client.query(
        `INSERT INTO api_usage (at, provider, action, user_name, ok, units, detail)
         SELECT * FROM unnest($1::timestamptz[], $2::text[], $3::text[], $4::text[], $5::boolean[], $6::int[], $7::text[])`,
        [keep.map((row) => row.at), keep.map((row) => row.provider), keep.map((row) => row.action), keep.map((row) => row.user),
          keep.map((row) => row.ok), keep.map((row) => row.units), keep.map((row) => row.detail || null)]
      );
    }
    await client.query('DELETE FROM api_usage WHERE id IN (SELECT id FROM api_usage ORDER BY at DESC, id DESC OFFSET 5000)');
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function saveChat(pool, user, role, content) {
  await pool.query('INSERT INTO chat_messages (user_name, role, content) VALUES ($1,$2,$3)', [user, role, String(content).slice(0, 2000)]);
}

export async function saveProposal(pool, proposal) {
  await pool.query(
    `INSERT INTO chat_proposals (id, by_name, incident_id, ref, title, action, agency, note, state)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT (id) DO UPDATE SET state = EXCLUDED.state, note = EXCLUDED.note`,
    [proposal.id, proposal.by, proposal.incidentId, proposal.ref, proposal.title, proposal.action, proposal.agency || '', proposal.note || '', proposal.state]
  );
}

export async function loadProposals(pool) {
  const { rows } = await pool.query(`SELECT id, by_name, incident_id, ref, title, action, agency, note, state FROM chat_proposals WHERE state = 'pending'`);
  return rows.map((row) => ({
    id: row.id, by: row.by_name, incidentId: row.incident_id, ref: row.ref, title: row.title,
    action: row.action, agency: row.agency, note: row.note, state: row.state
  }));
}

async function loadCameras(pool) {
  const { rows } = await pool.query('SELECT site_id, rtsp_url FROM site_cameras');
  return Object.fromEntries(rows.map((row) => [row.site_id, row.rtsp_url]));
}

async function saveCameras(pool, cameras, removed = []) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (removed.length) await client.query('DELETE FROM site_cameras WHERE site_id = ANY($1::text[])', [removed]);
    for (const [siteId, url] of Object.entries(cameras || {})) {
      await client.query(
        `INSERT INTO site_cameras (site_id, rtsp_url, updated_at) VALUES ($1, $2, now())
         ON CONFLICT (site_id) DO UPDATE SET rtsp_url = EXCLUDED.rtsp_url, updated_at = now()`,
        [siteId, url]
      );
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function loadUsers(pool) {
  const { rows } = await pool.query('SELECT name, role, password_hash FROM users ORDER BY name');
  return rows.map((row) => ({ name: row.name, role: row.role, hash: row.password_hash }));
}

async function saveUsers(pool, users) {
  for (const user of users) {
    await pool.query(
      `INSERT INTO users (name, role, password_hash) VALUES ($1, $2, $3)
       ON CONFLICT (name) DO UPDATE SET role = EXCLUDED.role, password_hash = EXCLUDED.password_hash, updated_at = now()`,
      [user.name, user.role, user.hash]
    );
  }
}

async function seedIfEmpty(pool, dataDir, users = []) {
  const sites = await loadSites(pool);
  if (!sites.length) {
    const fromDisk = readJson(dataDir, 'sites', DEFAULT_SITES);
    await saveSites(pool, Array.isArray(fromDisk) && fromDisk.length ? fromDisk : DEFAULT_SITES);
  }
  const incidents = await pool.query('SELECT 1 FROM incidents LIMIT 1');
  if (!incidents.rowCount) {
    const fromDisk = readJson(dataDir, 'incidents', []);
    if (Array.isArray(fromDisk) && fromDisk.length) await saveIncidents(pool, fromDisk);
  }
  const sessions = await pool.query('SELECT 1 FROM sessions LIMIT 1');
  if (!sessions.rowCount) {
    const fromDisk = readJson(dataDir, 'sessions', []);
    if (Array.isArray(fromDisk) && fromDisk.length) await saveSessions(pool, fromDisk);
  }
  const existing = await pool.query('SELECT 1 FROM users LIMIT 1');
  if (!existing.rowCount && users.length) await saveUsers(pool, users);
  const cameras = await pool.query('SELECT 1 FROM site_cameras LIMIT 1');
  if (!cameras.rowCount) {
    const fromDisk = readJson(dataDir, 'cameras', {});
    if (fromDisk && typeof fromDisk === 'object' && !Array.isArray(fromDisk) && Object.keys(fromDisk).length) {
      await saveCameras(pool, fromDisk);
    }
  }
}

export async function openPostgres(config) {
  const pool = createPool(config);
  await pool.query('SELECT 1');
  await migrate(pool);
  await seedIfEmpty(pool, config.dataDir, config.users);
  const saved = async (load, write) => {
    const loaded = await load(pool);
    return memoryDoc(loaded, changesOnly(loaded, (changed, removed, isNew) => write(pool, changed, removed, isNew)));
  };
  const log = async (load, write) => {
    const loaded = await load(pool);
    return memoryDoc(loaded, newOnly(loaded, (added) => write(pool, added)));
  };
  const sites = await saved(loadSites, saveSites);
  const incidents = await saved(loadIncidents, saveIncidents);
  const sessions = await saved(loadSessions, saveSessions);
  const inferences = await log(loadInferences, saveInferences);
  const usage = await log(loadUsage, saveUsage);
  const proposals = await loadProposals(pool);
  const users = await loadUsers(pool);
  const loadedCameras = await loadCameras(pool);
  const writeCameras = changesOnly(Object.entries(loadedCameras), (changed, removed) => saveCameras(pool, Object.fromEntries(changed), removed), ([siteId]) => siteId);
  const cameras = memoryDoc(loadedCameras, (value) => writeCameras(Object.entries(value || {})));
  return {
    pool,
    sites,
    incidents,
    sessions,
    inferences,
    usage,
    proposals,
    users,
    cameras,
    async close() {
      await Promise.all([sites.flush(), incidents.flush(), sessions.flush(), inferences.flush(), usage.flush(), cameras.flush()]);
      await pool.end();
    }
  };
}

export function checkMigrationSql() {
  const sql = readdirSync(MIGRATIONS).filter((name) => name.endsWith('.sql')).sort()
    .map((name) => readFileSync(path.join(MIGRATIONS, name), 'utf8')).join('\n');
  for (const table of ['sites', 'incidents', 'incident_timeline', 'incident_dispatches', 'sessions', 'session_samples', 'inferences', 'api_usage', 'chat_messages', 'chat_proposals', 'users', 'site_cameras']) {
    if (!sql.includes(`CREATE TABLE ${table}`)) throw new Error(table);
  }
  if (sql.includes('timestamp ') || sql.includes('varchar(') || sql.includes(' serial')) throw new Error('types');
  console.log('db sql ok');
}

if (import.meta.url === `file://${process.argv[1]}`) checkMigrationSql();
