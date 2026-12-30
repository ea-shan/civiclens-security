import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import { InferenceHTTPClient } from '@roboflow/inference-sdk';
import { ACK_SECONDS, INCIDENT_TYPES } from './agencies.js';
import { createAuth } from './auth.js';
import { dispatchIncident } from './dispatch.js';
import { createGemini, VOICE_LANGUAGES } from './gemini.js';
import { createIncidents } from './incidents.js';
import { createLimit } from './limits.js';
import { DEFAULT_SITES, isCoordinate, siteChange } from './sites.js';
import { openDocument } from './store.js';
import { BadRequest, PROFILES, sessionPlan, workflowSummary } from './workflow.js';

const NODE_TTL_MS = 15000;
const isJpeg = (buffer) => Buffer.isBuffer(buffer) && buffer.length > 100 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;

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
        connectSrc: ["'self'", ...(google.length ? ['data:', 'blob:', ...google] : [])],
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

export function createApp(config, { roboflow, gemini = createGemini(config), fetcher } = {}) {
  const app = express();
  const auth = createAuth(config);
  const streams = new Set();
  const nodes = new Map();
  const snapshotDir = path.join(config.dataDir, 'snapshots');
  const siteDoc = openDocument(config.dataDir, 'sites', DEFAULT_SITES);
  const incidentDoc = openDocument(config.dataDir, 'incidents', []);
  const sites = () => siteDoc.value;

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
    res.json({ status: 'ok', apiKeyConfigured: Boolean(config.roboflowKey), geminiConfigured: Boolean(config.geminiKey), loginConfigured: auth.configured });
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
      rtspSites: Object.keys(config.rtsp),
      capabilities: { inference: Boolean(config.roboflowKey), gemini: Boolean(config.geminiKey), visionModel: config.geminiVision },
      maps: { key: config.mapsKey, mapId: config.mapsId },
      storage: { durable: incidentDoc.durable, retentionDays: config.retentionDays }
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
      const rtspUrl = request.rtspSite ? config.rtsp[request.rtspSite] : undefined;
      if (request.rtspSite && !rtspUrl) return res.status(404).json({ error: 'That site has no fixed camera set up' });
      const client = roboflow || InferenceHTTPClient.init({ apiKey: config.roboflowKey, serverUrl: config.roboflowUrl });
      const iceServers = roboflow ? undefined : await client.fetchTurnConfig().catch(() => null);
      const answer = await client.initializeWebrtcWorker({
        offer: { sdp: offer.sdp, type: offer.type },
        ...workflow,
        config: { ...plan, ...(rtspUrl ? { rtspUrl } : {}), ...(iceServers ? { iceServers } : {}) }
      });
      res.json(answer);
    } catch (error) {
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
    if (!config.roboflowKey) return res.json({ iceServers: [] });
    try {
      const client = InferenceHTTPClient.init({ apiKey: config.roboflowKey, serverUrl: config.roboflowUrl });
      res.json({ iceServers: (await client.fetchTurnConfig()) || [] });
    } catch {
      res.json({ iceServers: [] });
    }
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
    const node = {
      siteId: req.site.id,
      by: req.user.name,
      at: Date.now(),
      position,
      metrics: {
        density: number(body.metrics?.density, 100),
        risk: number(body.metrics?.risk, 100),
        vehicles: number(body.metrics?.vehicles, 1000),
        people: number(body.metrics?.people, 5000),
        confidence: number(body.metrics?.confidence, 1),
        fps: number(body.metrics?.fps, 120)
      },
      frame: previous?.frame
    };
    nodes.set(req.site.id, node);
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
      res.json(await gemini.assess(req.body));
    } catch (error) {
      console.error('[Gemini] Scene check failed:', error.message);
      res.status(502).json({ error: 'The scene check did not finish. Try again.' });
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
      res.json({ line, audio: audio.data, mimeType: audio.mimeType });
    } catch (error) {
      console.error('[Gemini] Voice failed:', error.message);
      res.status(502).json({ error: 'The voice service is unavailable' });
    }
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
    }
  };
}

export function errorHandler(error, req, res, next) {
  if (res.headersSent) return next(error);
  const status = error.status >= 400 && error.status < 500 ? error.status : 500;
  if (status === 500) console.error('[Server]', error);
  res.status(status).json({ error: status === 413 ? 'That is too large' : status === 500 ? 'Something went wrong on the server' : 'The request could not be read' });
}
