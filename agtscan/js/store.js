// Data layer.
//
// Each domain area ("devices" = devices + locations, "persons" = persons +
// events) can be stored LOCAL (localStorage) or REMOTE (Postgres via the proxy,
// see remote.js / ../server/), configured independently.
//
// The local dataset is always kept intact in localStorage. When an area is set
// to remote, its in-memory data comes from the server while the local copy stays
// frozen in localStorage — so toggling back to local restores it unchanged.
//
// The public getters stay synchronous (the UI is built around that). Remote
// areas keep an in-memory mirror that is refreshed asynchronously; writes update
// memory optimistically and push to the server in the background, surfacing an
// error per area when the connection fails.

import { EVENT_TYPES } from './fitness.js';
import { remoteGet, remotePut, remotePing, remoteInit } from './remote.js';

const DATA_KEY = 'agtscan.data.v1';   // local dataset (all collections)
const CFG_KEY = 'agtscan.storage.v1'; // storage modes + connection + app settings

/* Part keys shared across the app. */
export const DEVICE_PART_LABELS = { plate: 'Maske', mouthPiece: 'Lungenautomat', bottle: 'Flasche', carrier: 'Trägerplatte' };
export const DEVICE_PART_CHECK_FIELDS = { plate: 'devicePlateCheckDate', mouthPiece: 'mouthPieceCheckDate', bottle: 'bottleCheckDate', carrier: 'carrierCheckDate' };
export const DEVICE_PART_ORDER = ['plate', 'mouthPiece', 'bottle', 'carrier'];

const AREAS = ['devices', 'persons'];
const AREA_COLLECTIONS = { devices: ['devices', 'locations'], persons: ['persons', 'events'] };

function uid() {
  return (crypto.randomUUID && crypto.randomUUID()) ||
    Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

const emptyCollections = () => ({ devices: [], locations: [], persons: [], events: [] });
const defaultCfg = () => ({
  devices: 'local',
  persons: 'local',
  conn: { proxyUrl: '', pgUrl: '', user: '', password: '' },
  settings: { deviceNotifications: true, personNotifications: true },
});

const listeners = new Set();
const errors = { devices: null, persons: null };
const loading = { devices: false, persons: false };

let cfg = loadCfg();
let data = emptyCollections();

initStore();

/* ============================================================
   Loading / persistence
   ============================================================ */

function loadCfg() {
  try {
    const raw = JSON.parse(localStorage.getItem(CFG_KEY) || '{}');
    const d = defaultCfg();
    return {
      devices: raw.devices === 'remote' ? 'remote' : 'local',
      persons: raw.persons === 'remote' ? 'remote' : 'local',
      conn: Object.assign(d.conn, raw.conn || {}),
      settings: Object.assign(d.settings, raw.settings || {}),
    };
  } catch { return defaultCfg(); }
}
function saveCfg() {
  try { localStorage.setItem(CFG_KEY, JSON.stringify(cfg)); } catch (e) { console.error('cfg persist failed', e); }
}

/** Read the canonical local dataset (collections only). */
function readLocalRaw() {
  try {
    const parsed = JSON.parse(localStorage.getItem(DATA_KEY) || '{}');
    return {
      devices: Array.isArray(parsed.devices) ? parsed.devices : [],
      locations: Array.isArray(parsed.locations) ? parsed.locations : [],
      persons: Array.isArray(parsed.persons) ? parsed.persons : [],
      events: Array.isArray(parsed.events) ? parsed.events : [],
    };
  } catch { return emptyCollections(); }
}
/** Write all four collections as the canonical local dataset. */
function writeLocalRaw(cols) {
  const out = { devices: cols.devices, locations: cols.locations, persons: cols.persons, events: cols.events };
  try { localStorage.setItem(DATA_KEY, JSON.stringify(out)); } catch (e) { console.error('persist failed', e); }
}

/**
 * Persist local areas only. Remote areas' collections are kept frozen (their
 * last local state) so toggling back to local restores them unchanged.
 */
function persistLocal() {
  const stored = readLocalRaw();
  const out = {};
  for (const area of AREAS) {
    for (const col of AREA_COLLECTIONS[area]) {
      out[col] = cfg[area] === 'local' ? data[col] : stored[col];
    }
  }
  try { localStorage.setItem(DATA_KEY, JSON.stringify(out)); } catch (e) { console.error('persist failed', e); }
}

function initStore() {
  const cfgExisted = localStorage.getItem(CFG_KEY) != null;

  // Migrate legacy app settings that used to live in the data blob.
  try {
    const legacy = JSON.parse(localStorage.getItem(DATA_KEY) || '{}');
    if (legacy && legacy.settings && !cfgExisted) {
      cfg.settings = Object.assign({}, cfg.settings, legacy.settings);
      saveCfg();
    }
  } catch { /* ignore */ }

  const local = readLocalRaw();
  migrateOrphans(local);     // fix devices without a valid location
  writeLocalRaw(local);      // keep the canonical local dataset clean
  data = local;              // in-memory starts from the local snapshot

  // Replace remote areas' in-memory data from the server.
  for (const area of AREAS) {
    if (cfg[area] === 'remote') { loading[area] = true; refreshArea(area); }
  }
}

/**
 * Devices from versions before the Standort feature (or whose location was
 * removed) have no valid locationId. Assign them to an "Unbekannt" location so
 * every device sits under a real, renameable heading.
 */
function migrateOrphans(cols) {
  const known = new Set(cols.locations.map((l) => l.id));
  const orphans = cols.devices.filter((d) => !d.locationId || !known.has(d.locationId));
  if (!orphans.length) return;
  let unknown = cols.locations.find((l) => l.name === 'Unbekannt');
  if (!unknown) {
    unknown = { id: uid(), name: 'Unbekannt', order: cols.locations.length };
    cols.locations.push(unknown);
  }
  orphans.forEach((d) => { d.locationId = unknown.id; });
}

/* ============================================================
   Change propagation + remote sync
   ============================================================ */

function notify() { listeners.forEach((fn) => fn()); }

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Persist a change to whichever backend the area uses, then re-render. */
function commit(area) {
  if (cfg[area] === 'remote') pushArea(area); // async, optimistic
  else persistLocal();
  notify();
}

function connReady() {
  return !!(cfg.conn && String(cfg.conn.proxyUrl || '').trim());
}
function humanErr(e) {
  const m = (e && e.message) ? e.message : String(e);
  if (/Failed to fetch|NetworkError|load failed|ECONNREFUSED/i.test(m)) return 'Keine Verbindung zum Server';
  return m;
}

// Make sure the full remote schema exists — once per connection configuration.
// Any change to the connection (new signature) re-runs it automatically.
let schemaEnsuredFor = null;
async function ensureSchema() {
  const sig = JSON.stringify(cfg.conn);
  if (schemaEnsuredFor === sig) return;
  await remoteInit(cfg.conn);
  schemaEnsuredFor = sig;
}

async function pushArea(area) {
  if (!connReady()) { errors[area] = 'Keine Server-URL konfiguriert'; notify(); return; }
  try {
    await ensureSchema();
    for (const col of AREA_COLLECTIONS[area]) await remotePut(cfg.conn, col, data[col]);
    errors[area] = null;
  } catch (e) {
    errors[area] = humanErr(e);
  }
  notify();
}

/** Pull a remote area's collections into memory. */
export async function refreshArea(area) {
  if (cfg[area] !== 'remote') return;
  if (!connReady()) { errors[area] = 'Keine Server-URL konfiguriert'; loading[area] = false; notify(); return; }
  loading[area] = true; errors[area] = null; notify();
  try {
    await ensureSchema();
    for (const col of AREA_COLLECTIONS[area]) data[col] = await remoteGet(cfg.conn, col);
    errors[area] = null;
  } catch (e) {
    errors[area] = humanErr(e);
  }
  loading[area] = false;
  notify();
}

/* ============================================================
   Storage configuration API
   ============================================================ */

export function getStorageConfig() {
  return { devices: cfg.devices, persons: cfg.persons, conn: { ...cfg.conn } };
}
export function areaMode(area) { return cfg[area]; }
export function areaError(area) { return errors[area]; }
export function areaLoading(area) { return loading[area]; }

export function setStorageMode(area, mode) {
  mode = mode === 'remote' ? 'remote' : 'local';
  if (!AREAS.includes(area) || cfg[area] === mode) return;
  cfg[area] = mode;
  saveCfg();
  if (mode === 'local') {
    // Restore the preserved local copy for this area.
    const stored = readLocalRaw();
    for (const col of AREA_COLLECTIONS[area]) data[col] = stored[col];
    errors[area] = null; loading[area] = false;
    notify();
  } else {
    refreshArea(area); // async
  }
}

export function setConnection(conn) {
  cfg.conn = Object.assign({}, cfg.conn, conn || {});
  saveCfg();
  for (const area of AREAS) if (cfg[area] === 'remote') refreshArea(area);
}

/** Try the connection without changing anything. Resolves { ok, error }. */
export async function testConnection(conn) {
  const c = conn || cfg.conn;
  if (!c || !String(c.proxyUrl || '').trim()) return { ok: false, error: 'Keine Server-URL' };
  try { await remotePing(c); return { ok: true }; }
  catch (e) { return { ok: false, error: humanErr(e) }; }
}

/* ============================================================
   Devices
   ============================================================ */

export function getDevices() {
  return [...data.devices].sort((a, b) => a.order - b.order);
}
export function getDevice(id) {
  return data.devices.find((d) => d.id === id) || null;
}
export function addDevice(deviceName, locationId = null) {
  const device = {
    id: uid(),
    deviceName,
    locationId: locationId || null,
    devicePlateNumber: '', devicePlateDate: null, devicePlateCheckDate: null,
    bottleNumber: '', bottleDate: null, bottleCheckDate: null,
    mouthPieceNumber: '', mouthPieceDate: null, mouthPieceCheckDate: null,
    carrierNumber: '', carrierDate: null, carrierCheckDate: null,
    editDate: new Date().toISOString(),
    order: data.devices.length,
    inspections: [],
  };
  data.devices.push(device);
  commit('devices');
  return device;
}
export function updateDevice(id, patch) {
  const d = getDevice(id);
  if (!d) return;
  Object.assign(d, patch, { editDate: new Date().toISOString() });
  commit('devices');
}
export function deleteDevice(id) {
  data.devices = data.devices.filter((d) => d.id !== id);
  reindex(data.devices);
  commit('devices');
}

/* Part-number scan sets number + records the scan date. */
export function setDevicePart(id, part, number) {
  const d = getDevice(id);
  if (!d) return;
  const map = {
    plate: ['devicePlateNumber', 'devicePlateDate'],
    bottle: ['bottleNumber', 'bottleDate'],
    mouthPiece: ['mouthPieceNumber', 'mouthPieceDate'],
    carrier: ['carrierNumber', 'carrierDate'],
  }[part];
  if (!map) return;
  d[map[0]] = number;
  d[map[1]] = new Date().toISOString();
  d.editDate = new Date().toISOString();
  commit('devices');
}

/* Set (or clear) the inspection-due date ("Prüfungstermin") for a part. */
export function setPartCheckDate(id, part, dateIso) {
  const d = getDevice(id);
  if (!d) return;
  const field = DEVICE_PART_CHECK_FIELDS[part];
  if (!field) return;
  d[field] = dateIso || null;
  d.editDate = new Date().toISOString();
  commit('devices');
}

/* Parts of a device that have an inspection-due date set. */
export function devicePartChecks(device) {
  return DEVICE_PART_ORDER
    .filter((p) => device[DEVICE_PART_CHECK_FIELDS[p]])
    .map((p) => ({ part: p, label: DEVICE_PART_LABELS[p], date: device[DEVICE_PART_CHECK_FIELDS[p]] }));
}

/* Find the device that carries a part with this barcode/number (case-insensitive). */
export function findDeviceByPartNumber(code) {
  if (!code) return null;
  const c = String(code).trim().toLowerCase();
  if (!c) return null;
  return data.devices.find((d) =>
    [d.devicePlateNumber, d.bottleNumber, d.mouthPieceNumber, d.carrierNumber]
      .some((n) => n && String(n).trim().toLowerCase() === c)) || null;
}

/* ---------------- Locations (Standorte) — part of the devices area ------- */

export function getLocations() {
  return [...data.locations].sort((a, b) => a.order - b.order);
}
export function getLocation(id) {
  return data.locations.find((l) => l.id === id) || null;
}
export function addLocation(name) {
  const loc = { id: uid(), name, order: data.locations.length };
  data.locations.push(loc);
  commit('devices');
  return loc;
}
export function updateLocation(id, patch) {
  const l = getLocation(id);
  if (!l) return;
  Object.assign(l, patch);
  commit('devices');
}
/* Removes a location; its devices become unassigned (locationId = null). */
export function deleteLocation(id) {
  data.devices.forEach((d) => { if (d.locationId === id) d.locationId = null; });
  data.locations = data.locations.filter((l) => l.id !== id);
  reindex(data.locations);
  commit('devices');
}

/* ---------------- Inspections ---------------- */

export function addInspection(deviceId, { state, pressure, notes, date }) {
  const d = getDevice(deviceId);
  if (!d) return;
  d.inspections.push({ id: uid(), state, pressure, notes: notes || '', date });
  commit('devices');
}
export function deleteInspection(deviceId, inspectionId) {
  const d = getDevice(deviceId);
  if (!d) return;
  d.inspections = d.inspections.filter((i) => i.id !== inspectionId);
  commit('devices');
}
export function lastInspectionDate(device) {
  if (!device.inspections.length) return null;
  return device.inspections.reduce((max, i) => (i.date > max ? i.date : max), device.inspections[0].date);
}
export function sortedInspections(device) {
  return [...device.inspections].sort((a, b) => (a.date < b.date ? 1 : -1));
}

/* ============================================================
   Persons
   ============================================================ */

export function getPersons() {
  return [...data.persons].sort((a, b) => a.order - b.order);
}
export function getPerson(id) {
  return data.persons.find((p) => p.id === id) || null;
}
export function addPerson(firstName, lastName, extra = {}) {
  const person = {
    id: uid(),
    firstName, lastName,
    order: data.persons.length,
    g263Date: null, exerciseDate: null, operationDate: null, courseDate: null, theoryDate: null,
    ...extra,
  };
  data.persons.push(person);
  commit('persons');
  return person;
}
export function updatePerson(id, patch) {
  const p = getPerson(id);
  if (!p) return;
  Object.assign(p, patch);
  commit('persons');
}
export function deletePerson(id) {
  data.persons = data.persons.filter((p) => p.id !== id);
  reindex(data.persons);
  commit('persons');
}

/* ---------------- Events (Veranstaltungen) — part of the persons area ---- */

export function getEvents() {
  return [...data.events].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}
export function getEvent(id) {
  return data.events.find((e) => e.id === id) || null;
}

/**
 * Record an event and update the matching requirement date for every
 * participant. Returns the created event (with a name snapshot of participants
 * so it stays readable even if a person is later deleted).
 */
export function addEvent({ type, date, participantIds }) {
  const def = EVENT_TYPES.find((t) => t.id === type);
  if (!def || !date) return null;
  const participants = [];
  for (const pid of participantIds || []) {
    const p = getPerson(pid);
    if (!p) continue;
    p[def.field] = date;
    participants.push({ id: p.id, name: p.firstName + ' ' + p.lastName });
  }
  const event = { id: uid(), type, date, participants };
  data.events.push(event);
  commit('persons');
  return event;
}

/** Removes the event log entry. Participant fitness dates are left untouched. */
export function deleteEvent(id) {
  data.events = data.events.filter((e) => e.id !== id);
  commit('persons');
}

/* ============================================================
   Settings (always local)
   ============================================================ */

export function getSettings() { return { ...cfg.settings }; }
export function updateSettings(patch) {
  Object.assign(cfg.settings, patch);
  saveCfg();
  notify();
}

/* ============================================================
   Bulk
   ============================================================ */

export function deleteAllData() {
  data = emptyCollections();
  writeLocalRaw(data);                         // wipe every local copy
  for (const area of AREAS) if (cfg[area] === 'remote') pushArea(area); // wipe remote too
  notify();
}
export function importPersons(parsedList) {
  let order = data.persons.length;
  for (const entry of parsedList) {
    data.persons.push({
      id: uid(),
      firstName: entry.firstName,
      lastName: entry.lastName,
      order: order++,
      g263Date: entry.g263Date || null,
      exerciseDate: entry.exerciseDate || null,
      operationDate: entry.operationDate || null,
      courseDate: entry.courseDate || null,
      theoryDate: entry.theoryDate || null,
    });
  }
  commit('persons');
}
export function exportData() {
  return JSON.stringify({ ...data, settings: cfg.settings }, null, 2);
}

/* ============================================================
   helpers
   ============================================================ */

function reindex(arr) {
  arr.sort((a, b) => a.order - b.order).forEach((item, i) => { item.order = i; });
}
