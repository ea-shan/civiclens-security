/**
 * CivicLens by AgentiQ Technologies.
 * Serves the control room and keeps the Roboflow, Gemini and camera credentials off the browser.
 */
import express from 'express';
import { createApp, errorHandler } from './server/app.js';
import { loadConfig } from './server/config.js';
import { dbConfigured, openPostgres } from './server/db.js';

try {
  process.loadEnvFile();
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

let config;
try {
  config = loadConfig();
} catch (error) {
  console.error(`[Config] ${error.message}`);
  process.exit(1);
}
if (!config) process.exit(1);

let store = null;
if (dbConfigured(config)) {
  try {
    store = await openPostgres(config);
  } catch (error) {
    console.error(`[DB] Could not connect: ${error.message}`);
    process.exit(1);
  }
}

const { app, auth, close: closeApp } = createApp(config, store ? { store } : {});
const close = () => {
  closeApp();
  store?.close();
};

let vite;
if (config.production) {
  app.use('/assets', express.static('public/assets', { immutable: true, maxAge: '1y', fallthrough: false }));
  app.use(express.static('public', { setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));
} else {
  const { createServer } = await import('vite');
  vite = await createServer({ configFile: './vite.config.js', server: { middlewareMode: true }, appType: 'spa' });
  app.use(vite.middlewares);
}
app.use(errorHandler);

const server = app.listen(config.port, (error) => {
  if (error) {
    console.error(`[Server] Could not listen on ${config.port}: ${error.message}`);
    process.exit(1);
  }
  console.log(`CivicLens is running on http://localhost:${config.port} (${config.production ? 'production' : 'development'})`);
  if (!config.roboflowKey) console.warn('  ROBOFLOW_API_KEY is not set. Cameras cannot start.');
  if (!auth.configured) {
    console.warn(config.production
      ? '  No accounts in PostgreSQL or CIVICLENS_USERS, so nobody can sign in.'
      : '  No accounts set. Everyone on this machine has admin access. Production requires sign-in.');
  }
  if (auth.configured && !config.sessionSecretSet) console.warn('  SESSION_SECRET is not set. A restart signs everyone out.');
  console.log(`  Dispatch: ${config.dispatchLive ? 'LIVE, webhooks will be called' : 'log only, nothing is sent to any agency'}`);
  console.log(`  Database: ${store ? 'PostgreSQL' : 'JSON files in DATA_DIR'}`);
});

let closing = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (closing) return;
    closing = true;
    close();
    vite?.close();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
