import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { AGENCIES } from './agencies.js';
import { DUPLEX_VOICE } from './duplex.js';

const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : '');

export function parseUsers(value) {
  let raw = text(value);
  if ((raw.startsWith("'") && raw.endsWith("'")) || (raw.startsWith('"') && raw.endsWith('"'))) raw = raw.slice(1, -1).trim();
  return raw.split(',').map((entry) => entry.trim()).filter(Boolean).map((entry) => {
    const [name, role, hash, ...rest] = entry.split(':');
    if (!/^[\w.-]{2,40}$/.test(name || '') || !['admin', 'operator', 'viewer'].includes(role) || !/^[0-9a-f]{32}\$[0-9a-f]{64}$/.test(hash || '') || rest.length) {
      throw new Error('CIVICLENS_USERS is not valid. Create entries with: npm run add-user -- <name> <admin|operator|viewer>');
    }
    return { name, role, hash };
  });
}

function readUsers(env) {
  try {
    return parseUsers(env.CIVICLENS_USERS);
  } catch (error) {
    if (text(env.DB_HOST)) {
      console.warn(`[Config] ${error.message} Using accounts from PostgreSQL.`);
      return [];
    }
    throw error;
  }
}

function httpsUrl(value, key) {
  if (!text(value)) return '';
  const url = new URL(text(value));
  if (url.protocol !== 'https:') throw new Error(`${key} must be an https:// address`);
  return url.href;
}

function phone(value, key) {
  const number = text(value).replace(/[\s-]/g, '');
  if (number && !/^\+?\d{3,15}$/.test(number)) throw new Error(`${key} must be a phone number`);
  return number;
}

function rtspSources(env) {
  const sources = {};
  for (const [key, value] of Object.entries(env)) {
    const match = key.match(/^CAMERA_RTSP_([A-Z0-9_]+)$/);
    if (!match || !text(value)) continue;
    if (!/^rtsps?:\/\/\S+$/i.test(value.trim())) throw new Error(`${key} must be an rtsp:// address`);
    sources[match[1].toLowerCase().replaceAll('_', '-')] = value.trim();
  }
  return sources;
}

export function loadConfig(env = process.env) {
  const production = env.NODE_ENV === 'production';
  const agencies = AGENCIES.map((agency) => {
    const suffix = agency.id.toUpperCase();
    return {
      ...agency,
      phone: phone(env[`DISPATCH_PHONE_${suffix}`], `DISPATCH_PHONE_${suffix}`) || agency.phone,
      webhook: httpsUrl(env[`DISPATCH_WEBHOOK_${suffix}`], `DISPATCH_WEBHOOK_${suffix}`)
    };
  });
  const retention = Number(env.RETENTION_DAYS);
  return {
    production,
    port: Number(env.PORT) || 3000,
    trustProxy: env.TRUST_PROXY === undefined ? (production ? 1 : false) : Number(env.TRUST_PROXY) || false,
    users: readUsers(env),
    sessionSecret: text(env.SESSION_SECRET) || randomBytes(32).toString('hex'),
    sessionSecretSet: Boolean(text(env.SESSION_SECRET)),
    dataDir: path.resolve(text(env.DATA_DIR) || 'data'),
    retentionDays: retention > 0 ? retention : 30,
    roboflowKey: text(env.ROBOFLOW_API_KEY) === 'your_api_key_here' ? '' : text(env.ROBOFLOW_API_KEY),
    roboflowUrl: text(env.ROBOFLOW_SERVER_URL) || undefined,
    roboflowPlan: text(env.ROBOFLOW_PLAN) || 'webrtc-gpu-small',
    geminiKey: text(env.GEMINI_API_KEY),
    geminiVoice: text(env.GEMINI_VOICE) || DUPLEX_VOICE,
    geminiTts: text(env.GEMINI_TTS_MODEL) || 'gemini-3.8-flash-tts',
    geminiVision: text(env.GEMINI_VISION_MODEL) || text(env.GEMINI_TEXT_MODEL) || 'gemini-3.8-flash',
    openrouterKey: text(env.OPENROUTER_API_KEY),
    openrouterModel: text(env.OPENROUTER_MODEL) || 'google/gemma-4-26b-a4b-it',
    openrouterOrigin: text(env.OPENROUTER_API_ORIGIN) || 'http://localhost:3000',
    mapsKey: text(env.GOOGLE_MAPS_API_KEY),
    mapsId: text(env.GOOGLE_MAPS_MAP_ID),
    dbHost: text(env.DB_HOST),
    dbPort: Number(env.DB_PORT) || 5432,
    dbName: text(env.DB_NAME),
    dbUser: text(env.DB_USERNAME) || text(env.DB_USER),
    dbPassword: text(env.DB_PASSWORD),
    dispatchLive: env.DISPATCH_MODE === 'live',
    dispatchSecret: text(env.DISPATCH_SECRET),
    agencies,
    rtsp: rtspSources(env)
  };
}

