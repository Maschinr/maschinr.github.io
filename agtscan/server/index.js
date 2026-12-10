// AGTScan proxy — lets the browser PWA use a remote PostgreSQL database.
//
// A browser cannot open a raw TCP connection to Postgres, so this small HTTP
// service sits in front of it. The PWA sends the Postgres connection details per
// request (headers X-DB-Url / X-DB-User / X-DB-Password) and this proxy runs the
// queries. Each collection is stored one row per record: (id, ord, data JSONB).
//
// SECURITY: this proxy connects with whatever credentials the client sends, so
// run it on a trusted network (or behind your own auth / allow-list) and serve
// it over HTTPS. Do not expose it openly on the public internet as-is.

'use strict';

const express = require('express');
const cors = require('cors');
const { Pool } = require('pg');

const app = express();
app.use(cors()); // reflects origin + requested headers (incl. the X-DB-* ones)
app.use(express.json({ limit: '8mb' }));

const COLLECTIONS = ['devices', 'locations', 'persons', 'events'];
const tableName = (c) => 'agtscan_' + c;

// Reuse a connection pool per distinct (url + user) so we don't reconnect each call.
const pools = new Map();
function getPool(req) {
  const rawUrl = (req.get('X-DB-Url') || '').trim();
  const headerUser = (req.get('X-DB-User') || '').trim();
  const headerPass = req.get('X-DB-Password');
  if (!rawUrl) { const e = new Error('X-DB-Url-Header fehlt'); e.status = 400; throw e; }

  // Parse the Postgres URL into discrete fields. We deliberately do NOT pass a
  // connectionString together with a separate password: node-postgres merges the
  // parsed connectionString OVER the config, which would overwrite the password
  // with the (absent) one from the URL and break SCRAM auth
  // ("client password must be a string").
  const urlStr = /^[a-z][a-z0-9+.-]*:\/\//i.test(rawUrl) ? rawUrl : 'postgresql://' + rawUrl;
  let u;
  try { u = new URL(urlStr); }
  catch { const e = new Error('Ungültige Postgres-URL'); e.status = 400; throw e; }

  const host = u.hostname;
  const port = u.port ? parseInt(u.port, 10) : 5432;
  const database = decodeURIComponent((u.pathname || '').replace(/^\//, '')) || undefined;
  // Dedicated header fields win over anything embedded in the URL.
  const user = headerUser || (u.username ? decodeURIComponent(u.username) : '') || undefined;
  const password = (headerPass != null && headerPass !== '')
    ? headerPass
    : (u.password ? decodeURIComponent(u.password) : undefined);

  const key = `${host}:${port}/${database || ''}|${user || ''}`;
  let pool = pools.get(key);
  if (!pool) {
    const cfg = { host, port, database, user, max: 4, connectionTimeoutMillis: 8000 };
    if (password !== undefined) cfg.password = String(password);
    if (/sslmode=require/i.test(rawUrl) || process.env.PGSSL === '1') cfg.ssl = { rejectUnauthorized: false };
    pool = new Pool(cfg);
    pool.on('error', () => {}); // keep the process alive on idle client errors
    pools.set(key, pool);
  }
  return pool;
}

// Create a collection's table and self-heal missing columns if a table with
// that name already exists in an incomplete shape.
async function ensureTable(q, c) {
  await q.query(
    `CREATE TABLE IF NOT EXISTS ${tableName(c)} (id TEXT PRIMARY KEY, ord DOUBLE PRECISION, data JSONB NOT NULL)`,
  );
  await q.query(`ALTER TABLE ${tableName(c)} ADD COLUMN IF NOT EXISTS ord DOUBLE PRECISION`);
  await q.query(`ALTER TABLE ${tableName(c)} ADD COLUMN IF NOT EXISTS data JSONB`);
}

// Ensure the complete schema (every collection) exists.
async function ensureSchema(q) {
  for (const c of COLLECTIONS) await ensureTable(q, c);
}

function validCollection(req, res) {
  const c = req.params.collection;
  if (!COLLECTIONS.includes(c)) { res.status(404).send('Unbekannte Collection'); return null; }
  return c;
}

// Health check: proves the proxy can reach the database and ensures the full
// schema is present (creates anything missing).
app.get('/api/health', async (req, res) => {
  try {
    const pool = getPool(req);
    await pool.query('SELECT 1');
    await ensureSchema(pool);
    res.json({ ok: true, tables: COLLECTIONS });
  } catch (e) {
    res.status(e.status || 502).send(e.message || 'Verbindung fehlgeschlagen');
  }
});

// Build the complete schema on demand (idempotent). The app calls this on connect.
app.post('/api/init', async (req, res) => {
  try {
    const pool = getPool(req);
    await ensureSchema(pool);
    res.json({ ok: true, tables: COLLECTIONS });
  } catch (e) {
    res.status(e.status || 502).send(e.message || 'Schema konnte nicht angelegt werden');
  }
});

// Read a whole collection, ordered.
app.get('/api/:collection', async (req, res) => {
  const c = validCollection(req, res);
  if (!c) return;
  try {
    const pool = getPool(req);
    await ensureTable(pool, c);
    const { rows } = await pool.query(`SELECT data FROM ${tableName(c)} ORDER BY ord NULLS LAST, id`);
    res.json(rows.map((r) => r.data));
  } catch (e) {
    res.status(e.status || 502).send(e.message || 'Fehler beim Lesen');
  }
});

// Replace a whole collection atomically.
app.put('/api/:collection', async (req, res) => {
  const c = validCollection(req, res);
  if (!c) return;
  const arr = Array.isArray(req.body) ? req.body : null;
  if (!arr) return res.status(400).send('Array im Body erwartet');

  let client;
  try {
    client = await getPool(req).connect();
  } catch (e) {
    return res.status(e.status || 502).send(e.message || 'Verbindung fehlgeschlagen');
  }
  try {
    await ensureTable(client, c);
    await client.query('BEGIN');
    await client.query(`DELETE FROM ${tableName(c)}`);
    for (const rec of arr) {
      if (!rec || typeof rec.id === 'undefined') continue;
      const ord = typeof rec.order === 'number' ? rec.order : null;
      await client.query(
        `INSERT INTO ${tableName(c)} (id, ord, data) VALUES ($1, $2, $3)
         ON CONFLICT (id) DO UPDATE SET ord = EXCLUDED.ord, data = EXCLUDED.data`,
        [String(rec.id), ord, rec],
      );
    }
    await client.query('COMMIT');
    res.json({ ok: true, count: arr.length });
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    res.status(e.status || 502).send(e.message || 'Fehler beim Schreiben');
  } finally {
    client.release();
  }
});

const PORT = process.env.PORT || 8787;
app.listen(PORT, () => console.log('AGTScan-Proxy läuft auf Port ' + PORT));
