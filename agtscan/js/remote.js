// Remote storage adapter.
//
// A browser cannot speak the PostgreSQL wire protocol directly, so all remote
// access goes through the small AGTScan proxy (see ../server/), which holds the
// actual pg connection. The proxy address, the Postgres URL and the credentials
// are supplied per request; the proxy exposes a tiny REST API per collection.

function base(conn) {
  return String(conn.proxyUrl || '').trim().replace(/\/+$/, '');
}

function headers(conn) {
  return {
    'Content-Type': 'application/json',
    'X-DB-Url': conn.pgUrl || '',
    'X-DB-User': conn.user || '',
    'X-DB-Password': conn.password || '',
  };
}

async function errText(res) {
  let body = '';
  try { body = (await res.text()).slice(0, 300); } catch { /* ignore */ }
  return `HTTP ${res.status}` + (body ? `: ${body}` : '');
}

/** Fetch a whole collection as an array of records. Throws on any failure. */
export async function remoteGet(conn, collection) {
  if (!base(conn)) throw new Error('Keine Server-URL konfiguriert');
  const res = await fetch(`${base(conn)}/api/${collection}`, { method: 'GET', headers: headers(conn) });
  if (!res.ok) throw new Error(await errText(res));
  const json = await res.json();
  if (!Array.isArray(json)) throw new Error('Ungültige Antwort vom Server');
  return json;
}

/** Replace a whole collection with the given array. Throws on any failure. */
export async function remotePut(conn, collection, arr) {
  if (!base(conn)) throw new Error('Keine Server-URL konfiguriert');
  const res = await fetch(`${base(conn)}/api/${collection}`, {
    method: 'PUT', headers: headers(conn), body: JSON.stringify(arr),
  });
  if (!res.ok) throw new Error(await errText(res));
}

/** Health check — also validates that the proxy can reach the database. */
export async function remotePing(conn) {
  if (!base(conn)) throw new Error('Keine Server-URL konfiguriert');
  const res = await fetch(`${base(conn)}/api/health`, { method: 'GET', headers: headers(conn) });
  if (!res.ok) throw new Error(await errText(res));
  return true;
}

/** Ask the proxy to create the complete schema if anything is missing. */
export async function remoteInit(conn) {
  if (!base(conn)) throw new Error('Keine Server-URL konfiguriert');
  const res = await fetch(`${base(conn)}/api/init`, { method: 'POST', headers: headers(conn) });
  if (!res.ok) throw new Error(await errText(res));
  return true;
}
