import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import { InferenceHTTPClient } from '@roboflow/inference-sdk';
import { ACK_SECONDS, INCIDENT_TYPES } from './agencies.js';
import { createAuth } from './auth.js';
import { dispatchIncident } from './dispatch.js';
import { cleanDraft, createAgent } from './agent.js';
import { createDuplex } from './duplex.js';
import { createGemini, VOICE_LANGUAGES } from './gemini.js';
import { cleanFacts } from './narrate.js';
import { createIncidents } from './incidents.js';
import { createLimit } from './limits.js';
import { DEFAULT_SITES, isCoordinate, siteChange } from './sites.js';
import { cleanSession, createSessions, nearestSample } from './sessions.js';
import { openDocument } from './store.js';
import { saveChat, saveProposal } from './db.js';
import { createUsage } from './usage.js';
import { BadRequest, PROFILES, sessionPlan, workflowSummary } from './workflow.js';

const NODE_TTL_MS = 15000;
const isJpeg = (buffer) => Buffer.isBuffer(buffer) && buffer.length > 100 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
const cleanRtsp = (value) => {
  const url = typeof value === 'string' ? value.trim() : '';
  return /^rtsps?:\/\/\S+$/i.test(url) && url.length <= 300 ? url : '';
};
const maskRtsp = (url) => {
  try {
    const parsed = new URL(url);
    if (parsed.password) parsed.password = '***';
    return parsed.toString();
  } catch {
    return 'rtsp://***';
  }
};

function securityHeaders(config) {
  // Google Maps needs its own hosts plus 'unsafe-eval'. Without a key those stay closed.
  const google = config.mapsKey ? ['https://*.googleapis.com', 'https://*.gstatic.com', 'https://*.google.com', 'https://*.ggpht.com', 'https://*.googleusercontent.com'] : [];
  return helmet({
    contentSecurityPolicy: config.production && {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", ...(google.length ? ["'unsafe-eval'", 'blob:', ...google] : [])],
        styleSrc: ["'self'", "'unsafe-inline'", ...(google.length ? ['https://fonts.googleapis.com'] : [])],
        fontSrc: ["'self'", 'data:', ...(google.length ? ['https://fonts.gstatic.com'] : [])],
        imgSrc: ["'self'", 'data:', 'blob:', 'https://tile.openstreetmap.org', ...google],
        mediaSrc: ["'self'", 'data:', 'blob:'],
        connectSrc: ["'self'", ...(config.geminiKey ? ['https://generativelanguage.googleapis.com'] : []), ...(google.length ? ['data:', 'blob:', ...google] : [])],
        frameSrc: google.length ? ['https://*.google.com'] : ["'none'"],
        workerSrc: ["'self'", 'blob:'],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"]
      }
    },
    crossOriginEmbedderPolicy: false,
    // OpenStreetMap and a referrer-restricted Google key both need the site's origin.
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' }
  });
}

/** Cookies are SameSite=Strict. This also stops writes that arrive from another site's page. */
function sameOrigin(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.headers.origin;
  const site = req.headers['sec-fetch-site'];
  let foreign = site === 'cross-site';
  if (origin) {
    try {
      foreign ||= new URL(origin).host !== req.headers.host && new URL(origin).host !== req.headers['x-forwarded-host'];
    } catch {
      foreign = true;
    }
  }
  if (foreign) return res.status(403).json({ error: 'Requests from other sites are not allowed' });
  next();
}

const istClock = (at) => new Date(at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false });

export function inferenceReport(rows) {
  const empty = () => ({ frames: 0, seen: {}, latest: [], inferred: [], recent: [] });
  const modes = { traffic: empty(), everyday: empty(), unknown: empty() };
  const latest = { traffic: new Map(), everyday: new Map(), unknown: new Map() };
  const recent = { traffic: [], everyday: [], unknown: [] };
  for (const item of rows) {
    const mode = item.mode === 'everyday' || item.mode === 'traffic' ? item.mode : 'unknown';
    const bucket = modes[mode];
    bucket.frames += 1;
    latest[mode].set(item.siteId, item);
    recent[mode].push(item);
    for (const [name, count] of Object.entries(item.detections || {})) {
      const n = Number(count || 0);
      if (n > 0) bucket.seen[name] = Math.max(bucket.seen[name] || 0, n);
    }
  }
  for (const mode of Object.keys(modes)) {
    modes[mode].latest = [...latest[mode].values()].map((item) => ({
      at: item.at, atIst: istClock(item.at), siteId: item.siteId, mode: item.mode || 'unknown', metrics: item.metrics, detections: item.detections, helmet: item.helmet
    }));
    modes[mode].recent = recent[mode].slice(-8).map((item) => ({
      atIst: istClock(item.at), siteId: item.siteId, detections: item.detections, helmet: item.helmet, risk: item.metrics?.risk || 0
    }));
    modes[mode].inferred = modes[mode].latest.map((item) => ({
      siteId: item.siteId,
      risk: item.metrics?.risk || 0,
      density: item.metrics?.density || 0,
      people: item.metrics?.people || 0,
      vehicles: item.metrics?.vehicles || 0,
      helmetOn: item.helmet?.on || 0,
      helmetOff: item.helmet?.off || 0
    }));
  }
  return modes;
}

export function createApp(config, { roboflow, gemini = createGemini(config), fetcher, store } = {}) {
  const app = express();
  const auth = createAuth({ ...config, users: store?.users?.length ? store.users : config.users });
  const streams = new Set();
  const nodes = new Map();
  const snapshotDir = path.join(config.dataDir, 'snapshots');
  const siteDoc = store?.sites || openDocument(config.dataDir, 'sites', DEFAULT_SITES);
  const incidentDoc = store?.incidents || openDocument(config.dataDir, 'incidents', []);
  const sessionDoc = store?.sessions || openDocument(config.dataDir, 'sessions', []);
  const inferDoc = store?.inferences || openDocument(config.dataDir, 'inferences', []);
  const usageDoc = store?.usage || openDocument(config.dataDir, 'usage', []);
  const cameraDoc = store?.cameras || openDocument(config.dataDir, 'cameras', {});
  const sessions = createSessions(sessionDoc);
  const snaps = inferDoc.value;
  const usage = createUsage(usageDoc);
  const proposals = new Map((store?.proposals || []).map((item) => [item.id, item]));
  const agent = createAgent(config, fetcher);
  const duplex = createDuplex(config, fetcher);
  const duplexCalls = new Map();
  const sites = () => siteDoc.value;
  const cameras = () => (cameraDoc.value && typeof cameraDoc.value === 'object' && !Array.isArray(cameraDoc.value) ? cameraDoc.value : {});
  const rtspUrl = (siteId) => cameras()[siteId] || config.rtsp[siteId];
  const rtspSites = () => [...new Set([...Object.keys(config.rtsp), ...Object.keys(cameras())])].filter((id) => rtspUrl(id));
  let turnAt = 0;
  let turnIce = null;
  let turnWait = null;
  const turnClient = () => {
    if (roboflow) return roboflow;
    if (!config.roboflowKey) return null;
    return InferenceHTTPClient.init({ apiKey: config.roboflowKey, serverUrl: config.roboflowUrl });
  };
  const cachedTurn = async () => {
    if (turnIce && Date.now() - turnAt < 600000) return turnIce;
    if (!turnWait) {
      turnWait = (async () => {
        const client = turnClient();
        if (!client?.fetchTurnConfig) return turnIce || [];
        try {
          const ice = (await client.fetchTurnConfig()) || [];
          turnIce = ice;
          turnAt = Date.now();
          return ice;
        } catch {
          return turnIce || [];
        }
      })().finally(() => { turnWait = null; });
    }
    return turnWait;
  };
  if (config.roboflowKey || roboflow?.fetchTurnConfig) cachedTurn().catch(() => {});

  const broadcast = (event, data) => {
    const chunk = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of streams) res.write(chunk);
  };
  const incidents = createIncidents(incidentDoc, { sites, onChange: (incident) => broadcast('incident', incident) });

  const limits = {
    login: createLimit(8, 15 * 60000, 'Too many sign-in attempts. Try again in 15 minutes.'),
    stream: createLimit(12, 10 * 60000, 'Too many camera starts. Try again in a few minutes.'),
    voice: createLimit(30, 60000, 'Voice limit reached. Try again in a minute.'),
    assess: createLimit(6, 60000, 'Scene check limit reached. Try again in a minute.'),
    narrate: createLimit(6, 60000, 'Scene description limit reached. Try again in a minute.'),
    chat: createLimit(20, 60000, 'Chat limit reached. Try again in a minute.'),
    write: createLimit(240, 60000, 'Too many requests. Slow down for a minute.')
  };

  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.use(securityHeaders(config));
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  }, sameOrigin, auth.identify);
  const json = express.json({ limit: '200kb' });
  const jpeg = express.raw({ type: 'image/jpeg', limit: '1mb' });
  const viewer = auth.need('viewer');
  const operator = [auth.need('operator'), limits.write.guard];
  const admin = [auth.need('admin'), limits.write.guard];

  // ---- Open to everyone
  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', apiKeyConfigured: Boolean(config.roboflowKey), geminiConfigured: Boolean(config.geminiKey), loginConfigured: auth.configured, database: store ? 'postgresql' : 'json' });
  });
  app.get('/api/session', (req, res) => {
    res.json({ user: req.user || null, loginConfigured: auth.configured, local: Boolean(auth.localUser) });
  });
  app.post('/api/login', limits.login.guard, json, (req, res) => {
    const { name, password } = req.body || {};
    if (!auth.configured) return res.status(503).json({ error: 'No operator accounts are set up on this server yet' });
    if (typeof name !== 'string' || typeof password !== 'string' || password.length > 200) return res.status(400).json({ error: 'Enter your name and password' });
    const user = auth.login(name.trim(), password);
    if (!user) return res.status(401).json({ error: 'That name and password do not match' });
    auth.setCookie(res, user);
    res.json({ user });
  });
  app.post('/api/logout', (req, res) => {
    auth.clearCookie(res);
    res.json({ user: null });
  });

  // ---- Everything the control room shows
  const liveNodes = (now = Date.now()) => [...nodes.values()].filter((node) => now - node.at < NODE_TTL_MS).map(({ frame, ...node }) => ({ ...node, hasFrame: Boolean(frame) }));
  app.get('/api/state', viewer, (req, res) => {
    res.json({
      user: req.user,
      sites: sites(),
      incidents: incidents.list().slice(0, 500),
      nodes: liveNodes(),
      incidentTypes: INCIDENT_TYPES,
      ackSeconds: ACK_SECONDS,
      agencies: config.agencies.map(({ webhook, ...agency }) => ({ ...agency, connected: Boolean(webhook) && config.dispatchLive })),
      dispatchLive: config.dispatchLive,
      profiles: PROFILES,
      rtspSites: rtspSites(),
      capabilities: { inference: Boolean(config.roboflowKey), gemini: Boolean(config.geminiKey), visionModel: config.geminiVision, agent: Boolean(config.openrouterKey), duplex: Boolean(config.geminiKey) },
      maps: { key: config.mapsKey, mapId: config.mapsId },
      storage: { durable: incidentDoc.durable, retentionDays: config.retentionDays, database: store ? 'postgresql' : 'json' }
    });
  });

  app.get('/api/events', viewer, (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no', Connection: 'keep-alive' });
    res.flushHeaders();
    res.write('retry: 3000\n\n');
    streams.add(res);
    // A long-lived stream must not outlast the session that opened it.
    const expiry = setTimeout(() => res.end(), 30 * 60000);
    req.on('close', () => {
      clearTimeout(expiry);
      streams.delete(res);
    });
  });

  // ---- Cameras
  app.post('/api/init-webrtc', auth.need('operator'), limits.stream.guard, json, async (req, res) => {
    const { offer, wrtcParams } = req.body || {};
    if (typeof offer?.sdp !== 'string' || offer?.type !== 'offer') return res.status(400).json({ error: 'Missing the WebRTC offer' });
    if (!config.roboflowKey && !roboflow) return res.status(503).json({ error: 'ROBOFLOW_API_KEY is not set on the server' });
    // The SDK passes only fields it knows, so CivicLens's own request travels in workflowsParameters.
    const request = wrtcParams?.workflowsParameters?.civiclens || {};
    try {
      const { workflow, config: plan } = sessionPlan(request, config.roboflowPlan);
      const cameraUrl = request.rtspSite ? rtspUrl(request.rtspSite) : undefined;
      if (request.rtspSite && !cameraUrl) return res.status(404).json({ error: 'That site has no fixed camera set up' });
      const client = roboflow || InferenceHTTPClient.init({ apiKey: config.roboflowKey, serverUrl: config.roboflowUrl });
      const iceServers = roboflow && !roboflow.fetchTurnConfig ? undefined : await cachedTurn();
      const answer = await client.initializeWebrtcWorker({
        offer: { sdp: offer.sdp, type: offer.type },
        ...workflow,
        config: { ...plan, ...(cameraUrl ? { rtspUrl: cameraUrl } : {}), ...(iceServers ? { iceServers } : {}) }
      });
      usage.record({ provider: 'roboflow', action: 'stream', user: req.user.name, ok: true });
      res.json(answer);
    } catch (error) {
      usage.record({ provider: 'roboflow', action: 'stream', user: req.user.name, ok: false });
      if (error instanceof BadRequest) return res.status(400).json({ error: error.message });
      // Upstream errors can carry the key or the camera address. Log them, never return them.
      const safe = String(error?.message || error).replaceAll(config.roboflowKey || '\0', '[key]').replace(/rtsps?:\/\/\S+/gi, '[camera]');
      console.error('[Roboflow] Could not start a stream:', safe);
      const status = safe.match(/\((\d{3})\)/)?.[1];
      const reason = status === '401' || status === '403' ? 'Roboflow rejected the API key'
        : status === '402' || status === '429' ? 'The Roboflow plan or rate limit was reached'
          : 'Roboflow could not start the stream';
      res.status(502).json({ error: reason });
    }
  });

  app.get('/api/turn-config', auth.need('operator'), async (req, res) => {
    if (!config.roboflowKey && !roboflow?.fetchTurnConfig) return res.json({ iceServers: [] });
    res.json({ iceServers: await cachedTurn() });
  });

  app.get('/api/workflow', viewer, (req, res) => {
    const mode = req.query.mode === 'everyday' ? 'everyday' : 'traffic';
    res.json({ models: workflowSummary({ mode, profile: req.query.profile, readPlates: req.query.plates === '1' }) });
  });

  const knownSite = (req, res, next) => {
    req.site = sites().find((item) => item.id === req.params.site);
    if (!req.site) return res.status(404).json({ error: 'No such site' });
    next();
  };

  // The browser running a camera reports here, so every other screen sees that site live.
  app.post('/api/sites/:site/telemetry', ...operator, knownSite, json, (req, res) => {
    const body = req.body || {};
    const number = (value, max) => (Number.isFinite(value) ? Math.min(max, Math.max(0, value)) : 0);
    if (body.ended) {
      nodes.delete(req.site.id);
      broadcast('node', { siteId: req.site.id, ended: true });
      return res.json({ ok: true });
    }
    const position = isCoordinate(body.position?.lat, body.position?.lng)
      ? { lat: body.position.lat, lng: body.position.lng, accuracyM: number(body.position.accuracyM, 1e6) } : null;
    const previous = nodes.get(req.site.id);
    const detections = {};
    if (body.detections && typeof body.detections === 'object') {
      for (const [name, count] of Object.entries(body.detections).slice(0, 40)) {
        if (typeof name === 'string' && name.length <= 80) detections[name] = number(Number(count), 500);
      }
    }
    const mode = body.mode === 'everyday' ? 'everyday' : 'traffic';
    const node = {
      siteId: req.site.id,
      by: req.user.name,
      at: Date.now(),
      mode,
      position,
      metrics: {
        density: number(body.metrics?.density, 100),
        risk: number(body.metrics?.risk, 100),
        vehicles: number(body.metrics?.vehicles, 1000),
        people: number(body.metrics?.people, 5000),
        confidence: number(body.metrics?.confidence, 1),
        fps: number(body.metrics?.fps, 120)
      },
      detections,
      helmet: { on: number(body.helmet?.on, 100), off: number(body.helmet?.off, 100) },
      frame: previous?.frame
    };
    nodes.set(req.site.id, node);
    snaps.push({ at: node.at, siteId: node.siteId, by: node.by, mode, metrics: node.metrics, detections, helmet: node.helmet });
    if (snaps.length > 400) snaps.shift();
    inferDoc.save(snaps);
    const { frame, ...open } = node;
    broadcast('node', { ...open, hasFrame: Boolean(frame) });
    res.json({ ok: true });
  });
  app.put('/api/sites/:site/frame', ...operator, knownSite, jpeg, (req, res) => {
    if (!isJpeg(req.body)) return res.status(400).json({ error: 'Send a JPEG picture' });
    const node = nodes.get(req.site.id);
    if (!node) return res.status(409).json({ error: 'That site is not live' });
    node.frame = req.body;
    res.json({ ok: true });
  });
  app.get('/api/sites/:site/frame', viewer, knownSite, (req, res) => {
    const node = nodes.get(req.site.id);
    if (!node?.frame || Date.now() - node.at > NODE_TTL_MS) return res.status(404).json({ error: 'No live picture' });
    res.type('image/jpeg').send(node.frame);
  });
  app.get('/api/cameras', ...admin, (req, res) => {
    res.json({
      cameras: rtspSites().map((siteId) => ({
        siteId,
        address: maskRtsp(rtspUrl(siteId)),
        stored: Boolean(cameras()[siteId])
      }))
    });
  });
  app.put('/api/sites/:site/camera', ...admin, knownSite, json, (req, res) => {
    const url = cleanRtsp(req.body?.rtspUrl);
    if (!url) return res.status(400).json({ error: 'Enter an rtsp:// camera address' });
    cameraDoc.save({ ...cameras(), [req.site.id]: url });
    res.json({ camera: { siteId: req.site.id, address: maskRtsp(url), stored: true }, rtspSites: rtspSites() });
  });
  app.delete('/api/sites/:site/camera', ...admin, knownSite, (req, res) => {
    const next = { ...cameras() };
    delete next[req.site.id];
    cameraDoc.save(next);
    res.json({ ok: true, rtspSites: rtspSites() });
  });
  app.patch('/api/sites/:site', ...admin, knownSite, json, (req, res) => {
    const { change, error } = siteChange(req.body);
    if (error) return res.status(400).json({ error });
    Object.assign(req.site, change);
    siteDoc.save();
    broadcast('site', req.site);
    res.json({ site: req.site });
  });

  // ---- Incidents
  const answer = (res, result) => (result.error ? res.status(result.code || 400).json({ error: result.error }) : res.json(result));
  app.post('/api/incidents', ...operator, json, (req, res) => answer(res, incidents.report(req.body, req.user.name)));
  app.post('/api/incidents/:id/status', ...operator, json, (req, res) => answer(res, incidents.setStatus(req.params.id, req.body?.status, req.user.name, req.body?.note)));
  app.post('/api/incidents/:id/notes', ...operator, json, (req, res) => answer(res, incidents.addNote(req.params.id, req.user.name, req.body?.note)));
  app.post('/api/incidents/:id/dispatch', ...operator, json, async (req, res) => {
    const incident = incidents.find(req.params.id);
    const agency = config.agencies.find((item) => item.id === req.body?.agency);
    if (!incident || !agency) return res.status(404).json({ error: 'No such incident or agency' });
    if (['resolved', 'dismissed'].includes(incident.status)) return res.status(409).json({ error: 'This incident is closed' });
    const note = typeof req.body.note === 'string' ? req.body.note.trim().slice(0, 400) : '';
    const dispatch = await dispatchIncident({ incident, agency, by: req.user.name, note, config, fetcher });
    res.json({ incident: incidents.addDispatch(incident, dispatch), dispatch });
  });
  const snapshotFile = (id) => path.join(snapshotDir, `${id}.jpg`);
  app.put('/api/incidents/:id/snapshot', ...operator, jpeg, (req, res) => {
    const incident = incidents.find(req.params.id);
    if (!incident) return res.status(404).json({ error: 'No such incident' });
    if (!isJpeg(req.body)) return res.status(400).json({ error: 'Send a JPEG picture' });
    if (incident.hasSnapshot) return res.status(409).json({ error: 'The evidence picture is already saved' });
    try {
      mkdirSync(snapshotDir, { recursive: true });
      writeFileSync(snapshotFile(incident.id), req.body);
    } catch (error) {
      console.error('[Store] Cannot save a snapshot:', error.message);
      return res.status(507).json({ error: 'The server could not save the picture' });
    }
    res.json({ incident: incidents.markSnapshot(incident) });
  });
  app.post('/api/incidents/:id/vehicles', ...operator, json, (req, res) => answer(res, incidents.addVehicle(req.params.id, req.body)));
  app.post('/api/incidents/:id/vehicles/:vehicle/plate', ...operator, json, (req, res) => answer(res, incidents.checkPlate(req.params.id, req.params.vehicle, req.user.name, req.body?.plate)));
  const knownVehicle = (req, res, next) => {
    req.incident = incidents.find(req.params.id);
    req.vehicle = req.incident?.vehicles?.find((item) => item.id === req.params.vehicle);
    if (!req.vehicle) return res.status(404).json({ error: 'No such vehicle' });
    next();
  };
  app.put('/api/incidents/:id/vehicles/:vehicle/picture', ...operator, knownVehicle, jpeg, (req, res) => {
    if (!isJpeg(req.body)) return res.status(400).json({ error: 'Send a JPEG picture' });
    // The picture a person checked the plate against must stay the one on file.
    if (req.vehicle.checkedBy) return res.status(409).json({ error: 'The plate was already checked against the saved picture' });
    try {
      mkdirSync(snapshotDir, { recursive: true });
      writeFileSync(snapshotFile(req.vehicle.id), req.body);
    } catch (error) {
      console.error('[Store] Cannot save a vehicle picture:', error.message);
      return res.status(507).json({ error: 'The picture could not be saved' });
    }
    res.json({ incident: incidents.markPicture(req.incident, req.vehicle) });
  });
  app.get('/api/incidents/:id/vehicles/:vehicle/picture', viewer, knownVehicle, (req, res) => {
    if (!req.vehicle.hasPicture) return res.status(404).json({ error: 'No picture of this vehicle' });
    try {
      res.type('image/jpeg').send(readFileSync(snapshotFile(req.vehicle.id)));
    } catch {
      res.status(404).json({ error: 'No picture of this vehicle' });
    }
  });
  app.get('/api/incidents/:id/snapshot', viewer, (req, res) => {
    const incident = incidents.find(req.params.id);
    if (!incident?.hasSnapshot) return res.status(404).json({ error: 'No picture for this incident' });
    try {
      res.type('image/jpeg').send(readFileSync(snapshotFile(incident.id)));
    } catch {
      res.status(404).json({ error: 'The picture is no longer stored' });
    }
  });

  // ---- Gemini
  app.post('/api/assess', auth.need('operator'), limits.assess.guard, jpeg, async (req, res) => {
    if (!config.geminiKey) return res.status(503).json({ error: 'GEMINI_API_KEY is not set on the server' });
    if (!isJpeg(req.body)) return res.status(400).json({ error: 'Send a JPEG picture' });
    try {
      const result = await gemini.assess(req.body);
      usage.record({ provider: 'gemini', action: 'assess', user: req.user.name, ok: true });
      res.json(result);
    } catch (error) {
      usage.record({ provider: 'gemini', action: 'assess', user: req.user.name, ok: false, detail: error.message });
      console.error('[Gemini] Scene check failed:', error.message);
      res.status(502).json({ error: 'The scene check did not finish. Try again.' });
    }
  });
  app.post('/api/narrate', auth.need('operator'), limits.narrate.guard, express.json({ limit: '1mb' }), async (req, res) => {
    if (!config.geminiKey) return res.status(503).json({ error: 'GEMINI_API_KEY is not set on the server' });
    const { lang, picture, facts } = req.body || {};
    const still = typeof picture === 'string' ? Buffer.from(picture, 'base64') : null;
    if (!isJpeg(still) || !VOICE_LANGUAGES.has(lang)) return res.status(400).json({ error: 'Need a JPEG picture and lang en, hi, or as' });
    try {
      const text = await gemini.narrate(still, cleanFacts(facts), lang);
      usage.record({ provider: 'gemini', action: 'narrate', user: req.user.name, ok: true });
      res.json({ text });
    } catch (error) {
      usage.record({ provider: 'gemini', action: 'narrate', user: req.user.name, ok: false, detail: error.message });
      console.error('[Gemini] Scene description failed:', error.message);
      res.status(502).json({ error: 'The scene could not be described' });
    }
  });
  app.post('/api/voice', auth.need('operator'), limits.voice.guard, json, async (req, res) => {
    if (!config.geminiKey) return res.status(503).json({ error: 'GEMINI_API_KEY is not set on the server' });
    const { lang, text } = req.body || {};
    if (typeof text !== 'string' || !text.trim() || text.length > 600 || !VOICE_LANGUAGES.has(lang)) {
      return res.status(400).json({ error: 'Need text (up to 600 characters) and lang en, hi, or as' });
    }
    const line = text.trim();
    try {
      const audio = await gemini.speak(line, lang);
      usage.record({ provider: 'gemini', action: 'voice', user: req.user.name, ok: true });
      res.json({ line, audio: audio.data, mimeType: audio.mimeType });
    } catch (error) {
      usage.record({ provider: 'gemini', action: 'voice', user: req.user.name, ok: false, detail: error.message });
      console.error('[Gemini] Voice failed:', error.message);
      const billing = /prepayment|credits|billing|402/i.test(error.message);
      res.status(502).json({ error: billing ? 'Gemini voice credits are depleted. Add billing in AI Studio. The browser voice will try next.' : 'The voice service is unavailable' });
    }
  });

  app.get('/api/sessions', viewer, (req, res) => {
    res.json({ sessions: sessions.list(req.user.name, req.user.role === 'admin') });
  });
  app.post('/api/sessions', ...operator, json, (req, res) => {
    const session = cleanSession(req.body, req.user.name);
    if (!session) return res.status(400).json({ error: 'Need a camera session with an id and start time' });
    res.json({ session: sessions.save(session) });
  });
  app.get('/api/inferences', viewer, (req, res) => {
    const siteId = typeof req.query.site === 'string' ? req.query.site : '';
    const rows = snaps.filter((item) => !siteId || item.siteId === siteId).slice(-80);
    res.json({ inferences: rows });
  });
  app.get('/api/usage', viewer, (req, res) => {
    res.json(usage.summary());
  });

  const runTool = async (name, args, user) => {
    if (name === 'list_incidents') {
      const status = typeof args.status === 'string' ? args.status : '';
      const limit = Math.min(30, Math.max(1, Number(args.limit) || 10));
      return incidents.list().filter((item) => !status || item.status === status).slice(0, limit)
        .map(({ id, ref, title, severity, siteName, status: state, createdAt, lastSeenAt, evidence }) => ({ id, ref, title, severity, siteName, status: state, createdAt, lastSeenAt, evidence }));
    }
    if (name === 'latest_inferences') {
      const siteId = typeof args.siteId === 'string' ? args.siteId : '';
      return inferenceReport(snaps.filter((item) => !siteId || item.siteId === siteId).slice(-80));
    }
    if (name === 'camera_at') {
      const when = Date.parse(args.at);
      if (!Number.isFinite(when)) return { error: 'Need a timestamp' };
      const siteId = typeof args.siteId === 'string' ? args.siteId : '';
      const pool = snaps.filter((item) => !siteId || item.siteId === siteId);
      if (pool.length) return pool.reduce((best, item) => (Math.abs(item.at - when) < Math.abs(best.at - when) ? item : best));
      const saved = sessions.list(user.name, user.role === 'admin');
      for (const session of saved) {
        const sample = nearestSample(session, when);
        if (sample) return { session: session.id, place: session.place, sample };
      }
      return { error: 'No camera data near that time' };
    }
    if (name === 'list_sessions') {
      const limit = Math.min(20, Math.max(1, Number(args.limit) || 8));
      return sessions.list(user.name, user.role === 'admin').slice(0, limit).map((item) => ({
        id: item.id, place: item.place, startedAt: item.startedAt, endedAt: item.endedAt, lang: item.lang,
        lines: item.transcript.length, samples: item.samples.length
      }));
    }
    if (name === 'draft_incident_report') {
      const form = cleanDraft(args, sites());
      if (!form.siteId) return { error: 'Need a known site. Name one of the Golaghat sites.' };
      return { draft: true, form };
    }
    if (name === 'propose_incident_action') {
      const incident = incidents.find(args.incidentId) || incidents.list().find((item) => item.ref === args.incidentId);
      if (!incident) return { error: 'No such incident' };
      const action = args.action;
      if (!['acknowledged', 'resolved', 'dismissed', 'dispatch'].includes(action)) return { error: 'Unknown action' };
      const proposal = {
        id: `p-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
        by: user.name,
        incidentId: incident.id,
        ref: incident.ref,
        title: incident.title,
        action,
        agency: typeof args.agency === 'string' ? args.agency : '',
        note: typeof args.note === 'string' ? args.note.slice(0, 400) : '',
        state: 'pending'
      };
      proposals.set(proposal.id, proposal);
      if (store?.pool) saveProposal(store.pool, proposal).catch((error) => console.error('[DB] proposal', error.message));
      broadcast('notice', { text: `Approve ${action} for ${incident.ref}?`, proposal });
      return { pending: true, proposal };
    }
    if (name === 'notify_operator') {
      const text = String(args.text || '').slice(0, 280);
      if (!text) return { error: 'Need a notice' };
      broadcast('notice', { text });
      return { sent: true };
    }
    return { error: 'Unknown tool' };
  };

  app.post('/api/chat', ...operator, limits.chat.guard, json, async (req, res) => {
    const incoming = Array.isArray(req.body?.messages) ? req.body.messages : [];
    const history = incoming.filter((item) => item && ['user', 'assistant'].includes(item.role) && typeof item.content === 'string')
      .slice(-12).map((item) => ({ role: item.role, content: item.content.slice(0, 2000) }));
    if (!history.length || history.at(-1).role !== 'user') return res.status(400).json({ error: 'Send a chat message' });
    try {
      let draft = null;
      const result = await agent.chat(history, async (name, args) => {
        const out = await runTool(name, args, req.user);
        if (out?.form) draft = out.form;
        return out;
      });
      usage.record({ provider: 'openrouter', action: 'chat', user: req.user.name, ok: true });
      if (store?.pool) {
        saveChat(store.pool, req.user.name, 'user', history.at(-1).content).catch((error) => console.error('[DB] chat', error.message));
        saveChat(store.pool, req.user.name, 'assistant', result.reply).catch((error) => console.error('[DB] chat', error.message));
      }
      const pending = [...proposals.values()].filter((item) => item.by === req.user.name && item.state === 'pending');
      res.json({ ...result, proposals: pending, draft });
    } catch (error) {
      usage.record({ provider: 'openrouter', action: 'chat', user: req.user.name, ok: false });
      console.error('[Agent]', error.message);
      res.status(502).json({ error: 'The CivicLens agent could not answer. Try again.' });
    }
  });
  app.post('/api/chat/duplex', ...operator, limits.chat.guard, json, async (req, res) => {
    try {
      const siteId = typeof req.body?.siteId === 'string' ? req.body.siteId : '';
      const report = inferenceReport(snaps.filter((item) => !siteId || item.siteId === siteId).slice(-80));
      const seed = `Current CivicLens inference for site ${siteId || 'all'}: ${JSON.stringify(report)}. Speak these detections when asked what the camera sees. Call latest_inferences with this site before a later camera answer.`;
      const session = await duplex.start(seed);
      duplexCalls.set(session.id, req.user.name);
      usage.record({ provider: 'gemini', action: 'duplex', user: req.user.name, ok: true });
      res.json(session);
    } catch (error) {
      usage.record({ provider: 'gemini', action: 'duplex', user: req.user.name, ok: false, detail: error.message });
      console.error('[Duplex]', error.message);
      res.status(config.geminiKey ? 502 : 503).json({
        error: config.geminiKey ? 'The duplex conversation could not start. Try again.' : 'GEMINI_API_KEY is not set on the server'
      });
    }
  });
  app.post('/api/chat/duplex/webrtc', ...operator, json, async (req, res) => {
    const id = typeof req.body?.id === 'string' ? req.body.id : '';
    const offer = typeof req.body?.offer_sdp === 'string' ? req.body.offer_sdp : '';
    if (!id || duplexCalls.get(id) !== req.user.name) return res.status(404).json({ error: 'No such duplex session' });
    if (!offer.startsWith('v=0')) return res.status(400).json({ error: 'Send a WebRTC offer' });
    try {
      res.json({ answer_sdp: await duplex.answer(id, offer) });
    } catch (error) {
      console.error('[Duplex]', error.message);
      res.status(502).json({ error: 'The duplex conversation could not connect. Try again.' });
    }
  });
  app.post('/api/chat/duplex/tool', ...operator, json, async (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name : '';
    const args = req.body?.arguments && typeof req.body.arguments === 'object' && !Array.isArray(req.body.arguments) ? req.body.arguments : {};
    const result = await runTool(name, args, req.user);
    const pending = [...proposals.values()].filter((item) => item.by === req.user.name && item.state === 'pending');
    res.json({ result, proposals: pending, draft: result?.form || null });
  });
  app.post('/api/chat/proposals/:id/:decision', ...operator, json, async (req, res) => {
    const proposal = proposals.get(req.params.id);
    if (!proposal || proposal.by !== req.user.name) return res.status(404).json({ error: 'No such proposal' });
    if (proposal.state !== 'pending') return res.status(409).json({ error: 'That proposal is already closed' });
    if (req.params.decision === 'reject') {
      proposal.state = 'rejected';
      if (store?.pool) saveProposal(store.pool, proposal).catch((error) => console.error('[DB] proposal', error.message));
      return res.json({ proposal });
    }
    if (req.params.decision !== 'approve') return res.status(400).json({ error: 'Approve or reject' });
    if (proposal.action === 'dispatch') {
      const incident = incidents.find(proposal.incidentId);
      const agency = config.agencies.find((item) => item.id === proposal.agency);
      if (!incident || !agency) return res.status(404).json({ error: 'No such incident or agency' });
      const dispatch = await dispatchIncident({ incident, agency, by: req.user.name, note: proposal.note, config, fetcher });
      proposal.state = 'approved';
      if (store?.pool) saveProposal(store.pool, proposal).catch((error) => console.error('[DB] proposal', error.message));
      return res.json({ proposal, incident: incidents.addDispatch(incident, dispatch), dispatch });
    }
    const result = incidents.setStatus(proposal.incidentId, proposal.action, req.user.name, proposal.note || 'Approved from the master agent');
    if (result.error) return res.status(result.code || 400).json({ error: result.error });
    proposal.state = 'approved';
    if (store?.pool) saveProposal(store.pool, proposal).catch((error) => console.error('[DB] proposal', error.message));
    res.json({ proposal, incident: result.incident });
  });

  app.use('/api', (req, res) => res.status(404).json({ error: 'No such endpoint' }));

  function prune() {
    for (const id of incidents.prune(config.retentionDays)) rmSync(snapshotFile(id), { force: true });
  }
  prune();
  const timers = [
    setInterval(() => incidents.escalate(), 5000),
    setInterval(prune, 3600000),
    setInterval(() => { for (const res of streams) res.write(': keep-alive\n\n'); }, 20000),
    setInterval(() => {
      for (const [id, node] of nodes) {
        if (Date.now() - node.at < NODE_TTL_MS) continue;
        nodes.delete(id);
        broadcast('node', { siteId: id, ended: true });
      }
    }, 5000)
  ];
  timers.forEach((timer) => timer.unref());

  return {
    app,
    auth,
    close() {
      timers.forEach(clearInterval);
      for (const res of streams) res.end();
      siteDoc.flush();
      incidentDoc.flush();
      sessionDoc.flush();
      inferDoc.flush();
      usageDoc.flush();
    }
  };
}

export function errorHandler(error, req, res, next) {
  if (res.headersSent) return next(error);
  const status = error.status >= 400 && error.status < 500 ? error.status : 500;
  if (status === 500) console.error('[Server]', error);
  res.status(status).json({ error: status === 413 ? 'That is too large' : status === 500 ? 'Something went wrong on the server' : 'The request could not be read' });
}
