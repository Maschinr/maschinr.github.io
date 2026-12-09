import { icons } from './icons.js';
import {
  el, iconEl, formatDate, formatDateShort, formatDateLong, toDateInput, fromDateInput,
  toast, openModal, confirmDialog,
} from './ui.js';
import * as store from './store.js';
import {
  isFit, requirementStatus, REQUIREMENTS, deadlineRequirements, fitnessExpiryDate, EVENT_TYPES,
} from './fitness.js';
import { parseFeuerOn } from './importer.js';
import { scannerSupported, startScanner } from './scanner.js';
import { checkDeadlines, requestNotificationPermission } from './notifications.js';

/* ============================================================
   Navigation config
   ============================================================ */

const NAV = [
  { id: 'devices', label: 'Geräte', icon: icons.cube },
  { id: 'persons', label: 'Personen', icon: icons.person },
  { id: 'appointments', label: 'Termine', icon: icons.clipboard },
  { id: 'settings', label: 'Einstellungen', short: 'Einstell.', icon: icons.gear },
];

const STATE_META = {
  passed: { label: 'Bestanden', short: 'Bestanden', color: 'green', icon: icons.check },
  passedWithWarning: { label: 'Bestanden mit Warnung', short: 'Warnung', color: 'amber', icon: icons.warning },
  failed: { label: 'Nicht bestanden', short: 'Fehler', color: 'red', icon: icons.x },
};

/* ============================================================
   Router
   ============================================================ */

function currentRoute() {
  const raw = location.hash.replace(/^#\/?/, '');
  const parts = raw.split('/').filter(Boolean);
  const section = parts[0] && NAV.some((n) => n.id === parts[0]) ? parts[0] : 'devices';
  return { section, id: parts[1] || null };
}
function go(hash) { location.hash = hash; }

/* ============================================================
   Shell
   ============================================================ */

const root = document.getElementById('app');
let contentEl, pageEl, topbarTitleEl, backBtn, topbarActionSlot;
const scrollMemory = {};

function buildShell() {
  const brand = el('div', { class: 'brand' },
    el('img', { class: 'brand__logo', src: 'icons/icon.svg', alt: '' }),
    el('div', {},
      el('div', { class: 'brand__name' }, 'AGTScan'),
      el('div', { class: 'brand__sub' }, 'Atemschutz-Verwaltung'),
    ),
  );
  const splitAt = Math.ceil(NAV.length / 2);

  const nav = el('nav', { class: 'nav' });
  NAV.forEach((item, i) => {
    if (i === splitAt) {
      nav.append(el('button', { class: 'nav__item nav__item--scan', type: 'button',
        'aria-label': 'Scannen', onclick: openScanLookup },
        iconEl(icons.scan), el('span', {}, 'Scannen')));
    }
    const badge = el('span', { class: 'nav__badge', dataset: { badge: item.id } });
    badge.style.display = 'none';
    nav.append(el('a', { class: 'nav__item', href: `#/${item.id}`, dataset: { nav: item.id } },
      iconEl(item.icon), el('span', {}, item.label), badge));
  });
  const sidebar = el('aside', { class: 'sidebar' }, brand, nav,
    el('div', { class: 'sidebar__foot' }, 'Version 1.1.0'));

  backBtn = el('button', { class: 'topbar__back', 'aria-label': 'Zurück', onclick: () => history.back() }, iconEl(icons.chevronLeft));
  topbarTitleEl = el('h1', { class: 'topbar__title' }, 'Geräte');
  topbarActionSlot = el('div', { style: 'display:flex;gap:8px;align-items:center' });
  const topbar = el('header', { class: 'topbar' }, backBtn, topbarTitleEl,
    el('div', { class: 'topbar__spacer' }), topbarActionSlot);

  pageEl = el('main', { class: 'page' });
  contentEl = el('section', { class: 'content' }, topbar, pageEl);

  const tabbar = el('nav', { class: 'tabbar' });
  NAV.forEach((item, i) => {
    if (i === splitAt) {
      tabbar.append(el('button', { class: 'tabbar__item tabbar__scan-wrap', type: 'button',
        'aria-label': 'Scannen', onclick: openScanLookup },
        el('span', { class: 'tabbar__scan' }, iconEl(icons.scan))));
    }
    const badge = el('span', { class: 'tabbar__badge', dataset: { tabbadge: item.id } });
    badge.style.display = 'none';
    tabbar.append(el('a', { class: 'tabbar__item', href: `#/${item.id}`, dataset: { tab: item.id } },
      iconEl(item.icon), el('span', {}, item.short || item.label), badge));
  });

  root.append(el('div', { class: 'app' }, sidebar, contentEl, tabbar));
}

function setActiveNav(section) {
  document.querySelectorAll('[data-nav]').forEach((n) => n.classList.toggle('active', n.dataset.nav === section));
  document.querySelectorAll('[data-tab]').forEach((n) => n.classList.toggle('active', n.dataset.tab === section));
}

function updateBadges() {
  const count = appointmentsCount();
  document.querySelectorAll('[data-badge], [data-tabbadge]').forEach((b) => {
    const id = b.dataset.badge || b.dataset.tabbadge;
    if (id === 'appointments' && count > 0) {
      b.textContent = count > 99 ? '99+' : String(count);
      b.style.display = 'inline-flex';
    } else {
      b.style.display = 'none';
    }
  });
}

/* ============================================================
   Render
   ============================================================ */

function render() {
  const route = currentRoute();
  const key = location.hash;
  const view = buildView(route);

  setActiveNav(route.section);
  topbarTitleEl.textContent = view.title;
  backBtn.classList.toggle('show', !!view.back);
  topbarActionSlot.replaceChildren(...(view.actions || []));

  pageEl.replaceChildren(view.node);
  updateBadges();

  requestAnimationFrame(() => {
    window.scrollTo(0, scrollMemory[key] || 0);
  });
}

function buildView(route) {
  if (route.section === 'devices') return route.id ? deviceDetailView(route.id) : deviceListView();
  if (route.section === 'persons') return route.id ? personDetailView(route.id) : personListView();
  if (route.section === 'appointments') return appointmentsView();
  if (route.section === 'settings') return settingsView();
  return deviceListView();
}

/* ============================================================
   Shared row builders
   ============================================================ */

function chevron() {
  return el('span', { class: 'row__chevron' }, iconEl(icons.chevronRight));
}
function emptyState(iconSvg, text) {
  return el('div', { class: 'empty' },
    el('div', { class: 'empty__icon' }, iconEl(iconSvg)),
    el('div', {}, text));
}

/**
 * For a remote area: returns a view node when it is loading or cannot connect,
 * otherwise null (so the normal list renders). Shown per area as requested.
 */
function remoteGate(area, iconSvg) {
  if (store.areaMode(area) !== 'remote') return null;
  if (store.areaLoading(area)) return emptyState(iconSvg, 'Verbinde mit Datenbank…');
  const err = store.areaError(area);
  if (!err) return null;
  return el('div', {},
    el('div', { class: 'remote-error' },
      iconEl(icons.warning),
      el('div', {},
        el('div', { style: 'font-weight:650;margin-bottom:4px' }, 'Keine Datenbankverbindung'),
        el('div', { style: 'font-size:0.85rem;color:var(--text-2);line-height:1.4' }, err))),
    el('div', { style: 'display:flex;gap:10px;justify-content:center;margin-top:16px' },
      el('button', { class: 'btn btn--ghost', onclick: () => store.refreshArea(area) }, 'Erneut versuchen'),
      el('a', { class: 'btn btn--ghost', href: '#/settings' }, 'Einstellungen')));
}

/** A tappable label/value row inside a card. */
function fieldRow({ label, value, onclick, muted }) {
  return el('button', { class: 'field', onclick },
    el('span', { class: 'field__label' }, label),
    el('span', { class: 'field__value' + (muted ? ' muted' : '') }, value || '—'),
    el('span', { class: 'row__chevron', style: 'margin-left:8px' }, iconEl(icons.chevronRight)));
}

/* ============================================================
   DEVICES — list
   ============================================================ */

function deviceListView() {
  const gate = remoteGate('devices', icons.cube);
  if (gate) return { title: 'Geräte', node: gate };

  const locations = store.getLocations();
  const devices = store.getDevices();
  const addBtn = el('button', { class: 'icon-btn', 'aria-label': 'Standort anlegen', onclick: openAddLocation }, iconEl(icons.plus));

  const node = el('div', {});

  if (!locations.length && !devices.length) {
    node.append(emptyState(icons.mapPin, 'Noch keine Standorte. Tippe auf +, um einen Standort anzulegen.'));
    return { title: 'Geräte', actions: [addBtn], node };
  }

  // One group per location, in order.
  locations.forEach((loc) => {
    const inLoc = devices.filter((d) => d.locationId === loc.id);
    node.append(locationHeader(loc));
    node.append(deviceRowCard(inLoc, 'Noch keine Geräte. Tippe auf +, um eins hinzuzufügen.'));
  });

  // Devices without a (known) location — legacy data or after a location was deleted.
  const known = new Set(locations.map((l) => l.id));
  const orphan = devices.filter((d) => !d.locationId || !known.has(d.locationId));
  if (orphan.length) {
    node.append(el('div', { class: 'loc-head' },
      el('div', { class: 'loc-head__name loc-head__name--static' }, iconEl(icons.inbox), el('span', {}, 'Ohne Standort'))));
    node.append(deviceRowCard(orphan, '—'));
  }

  return { title: 'Geräte', actions: [addBtn], node };
}

function locationHeader(location) {
  return el('div', { class: 'loc-head' },
    el('button', { class: 'loc-head__name', onclick: () => editLocation(location) },
      iconEl(icons.mapPin), el('span', {}, location.name)),
    el('button', { class: 'icon-btn icon-btn--sm', 'aria-label': `Gerät in „${location.name}“ hinzufügen`,
      onclick: () => addDeviceAtLocation(location.id) }, iconEl(icons.plus)));
}

function deviceRowCard(devices, emptyText) {
  const card = el('div', { class: 'card' });
  if (!devices.length) {
    card.append(el('div', { class: 'empty', style: 'padding:20px' }, emptyText));
    return card;
  }
  const list = el('div', { class: 'list' });
  devices.forEach((d) => {
    const sub = deviceSubtitle(d);
    list.append(el('a', { class: 'list__row', href: `#/devices/${d.id}`, dataset: { id: d.id } },
      el('div', { class: 'row__main' },
        el('div', { class: 'row__title' }, d.deviceName),
        sub && el('div', { class: 'row__sub' }, sub)),
      chevron()));
  });
  card.append(list);
  return card;
}

function deviceSubtitle(d) {
  const last = store.lastInspectionDate(d);
  if (last) return 'Letzte Prüfung: ' + formatDate(last);
  return 'Noch keine Prüfung';
}

function openAddLocation() {
  formModal({
    title: 'Standort anlegen',
    fields: [{ key: 'name', label: 'Name', placeholder: 'z. B. Gerätehaus, LF 20', required: true }],
    submitLabel: 'Anlegen',
    onSubmit: (v) => {
      store.addLocation(v.name.trim());
      toast('Standort angelegt');
    },
  });
}

function addDeviceAtLocation(locationId) {
  formModal({
    title: 'Gerät hinzufügen',
    fields: [{ key: 'deviceName', label: 'Name', placeholder: 'Erforderlich', required: true }],
    submitLabel: 'Hinzufügen',
    onSubmit: (v) => {
      const d = store.addDevice(v.deviceName.trim(), locationId);
      toast('Gerät hinzugefügt');
      go(`#/devices/${d.id}`);
    },
  });
}

function editLocation(location) {
  openModal((close) => {
    const modal = el('div', { class: 'modal' });
    const input = el('input', { class: 'input', type: 'text', value: location.name });
    const save = () => {
      const name = input.value.trim();
      if (!name) { input.focus(); return; }
      store.updateLocation(location.id, { name });
      toast('Gespeichert');
      close();
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
    modal.append(
      el('div', { class: 'modal__head' },
        el('div', { class: 'modal__title' }, 'Standort bearbeiten'),
        el('button', { class: 'modal__close', onclick: close, 'aria-label': 'Schließen' }, iconEl(icons.x))),
      el('div', { class: 'modal__body' },
        el('div', { class: 'form-group' }, el('label', { class: 'label' }, 'Name'), input)),
      el('div', { class: 'modal__foot' },
        el('button', { class: 'btn btn--danger', onclick: async () => {
          if (await confirmDialog({ title: 'Standort löschen?', message: `„${location.name}“ wird gelöscht. Die Geräte an diesem Standort bleiben erhalten und erscheinen unter „Ohne Standort“.`, confirmLabel: 'Löschen', danger: true })) {
            store.deleteLocation(location.id);
            toast('Standort gelöscht');
            close();
          }
        } }, 'Löschen'),
        el('button', { class: 'btn btn--primary', onclick: save }, 'Speichern')),
    );
    return modal;
  });
}

/* ============================================================
   DEVICES — detail
   ============================================================ */

function deviceDetailView(id) {
  const device = store.getDevice(id);
  if (!device) return notFoundView('Gerät nicht gefunden', '#/devices');

  const node = el('div', {});

  // General
  const loc = device.locationId ? store.getLocation(device.locationId) : null;
  node.append(el('div', { class: 'section-title' }, 'Allgemein'));
  node.append(el('div', { class: 'card' },
    fieldRow({
      label: 'Name', value: device.deviceName,
      onclick: () => editDeviceName(device),
    }),
    fieldRow({
      label: 'Standort', value: loc ? loc.name : 'Ohne Standort', muted: !loc,
      onclick: () => moveDeviceModal(device),
    })));

  // Parts — number (barcode) + inspection-due date
  node.append(el('div', { class: 'section-title' }, 'Teile & Prüftermine'));
  const now = new Date();
  const parts = [
    { key: 'plate', label: 'Maske', number: device.devicePlateNumber, scanDate: device.devicePlateDate, checkDate: device.devicePlateCheckDate, scanText: 'Maskennummer' },
    { key: 'mouthPiece', label: 'Lungenautomat', number: device.mouthPieceNumber, scanDate: device.mouthPieceDate, checkDate: device.mouthPieceCheckDate, scanText: 'Lungenautomatennummer' },
    { key: 'bottle', label: 'Flasche', number: device.bottleNumber, scanDate: device.bottleDate, checkDate: device.bottleCheckDate, scanText: 'Flaschennummer' },
  ];
  parts.forEach((p) => {
    const scanIcon = iconEl(icons.scan); scanIcon.style.color = 'var(--text-3)';
    const calIcon = iconEl(icons.calendar); calIcon.style.color = 'var(--text-3)';
    const overdue = p.checkDate && new Date(p.checkDate) < now;
    node.append(el('div', { class: 'card part-card' },
      el('button', { class: 'field', onclick: () => scanPart(device, p) },
        scanIcon,
        el('div', { class: 'field__body' },
          el('div', {}, p.label),
          el('div', { class: 'field__hint', style: 'color:var(--text-3)' }, p.scanDate ? 'Gescannt: ' + formatDate(p.scanDate) : 'Nummer nicht erfasst')),
        el('div', { class: 'field__value' + (p.number ? '' : ' muted') }, p.number || '—')),
      el('button', { class: 'field', onclick: () => editPartCheckDate(device, p) },
        calIcon,
        el('div', { class: 'field__body' },
          el('div', {}, 'Prüfungstermin'),
          !p.checkDate && el('div', { class: 'field__hint', style: 'color:var(--text-3)' }, 'Nicht festgelegt')),
        el('div', { class: 'field__value' + (p.checkDate ? '' : ' muted') + (overdue ? ' overdue' : '') }, p.checkDate ? formatDate(p.checkDate) : '—'),
        el('span', { class: 'row__chevron', style: 'margin-left:8px' }, iconEl(icons.chevronRight)))));
  });

  // Inspections
  node.append(el('div', { class: 'section-title' }, 'Prüfungen'));
  const inspCard = el('div', { class: 'card' });
  const inspections = store.sortedInspections(device);
  if (!inspections.length) {
    inspCard.append(el('div', { class: 'empty', style: 'padding:24px' }, 'Noch keine Prüfungen erfasst.'));
  } else {
    const list = el('div', { class: 'list' });
    inspections.forEach((insp) => {
      const meta = STATE_META[insp.state] || STATE_META.passed;
      const pct = Math.max(0, Math.min(100, (insp.pressure / 350) * 100));
      const gauge = el('div', { class: 'gauge' }, el('span', { class: 'gauge__val' }, String(Math.round(insp.pressure))));
      gauge.style.setProperty('--p', pct);
      list.append(el('div', { class: 'list__row list__row--static insp-row' },
        el('span', { class: `dot ${meta.color}`, title: meta.label }),
        el('div', { class: 'row__main' },
          el('div', { class: 'row__title', style: 'font-weight:550' }, formatDate(insp.date)),
          el('div', { class: 'row__sub' }, meta.label + (insp.notes ? ' · ' + insp.notes : '')),
        ),
        gauge,
        el('button', { class: 'icon-btn icon-btn--ghost', 'aria-label': 'Prüfung löschen', style: 'color:var(--text-3)', onclick: async () => {
          if (await confirmDialog({ title: 'Prüfung löschen?', message: 'Diese Prüfung wird entfernt.', confirmLabel: 'Löschen', danger: true })) {
            store.deleteInspection(device.id, insp.id);
            toast('Prüfung gelöscht');
          }
        } }, iconEl(icons.trash)),
      ));
    });
    inspCard.append(list);
  }
  inspCard.append(el('button', { class: 'list__action', onclick: () => addInspectionModal(device) },
    iconEl(icons.plus), 'Prüfung hinzufügen'));
  node.append(inspCard);

  // Danger zone
  node.append(el('div', { style: 'margin-top:28px' },
    el('button', { class: 'btn btn--danger btn--block', onclick: async () => {
      if (await confirmDialog({ title: 'Gerät löschen?', message: `„${device.deviceName}“ und alle Prüfungen werden unwiderruflich gelöscht.`, confirmLabel: 'Löschen', danger: true })) {
        store.deleteDevice(device.id);
        toast('Gerät gelöscht');
        go('#/devices');
      }
    } }, iconEl(icons.trash), 'Gerät löschen')));

  return { title: device.deviceName, back: true, node };
}

function editDeviceName(device) {
  formModal({
    title: 'Namen editieren',
    fields: [{ key: 'deviceName', label: 'Name', value: device.deviceName, required: true }],
    submitLabel: 'Speichern',
    onSubmit: (v) => { store.updateDevice(device.id, { deviceName: v.deviceName.trim() }); toast('Gespeichert'); },
  });
}

function scanPart(device, part) {
  scanModal({
    title: part.scanText + ' scannen',
    current: part.number,
    onSubmit: (value) => {
      store.setDevicePart(device.id, part.key, value.trim());
      toast('Nummer gespeichert');
    },
  });
}

function editPartCheckDate(device, part) {
  const current = part.checkDate;
  openModal((close) => {
    const modal = el('div', { class: 'modal' });
    const input = el('input', { class: 'input', type: 'date', value: current ? toDateInput(current) : '' });
    input.style.fontSize = '1.05rem';
    modal.append(
      el('div', { class: 'modal__head' },
        el('div', { class: 'modal__title' }, part.label + ' — Prüfungstermin'),
        el('button', { class: 'modal__close', onclick: close, 'aria-label': 'Schließen' }, iconEl(icons.x))),
      el('div', { class: 'modal__body' },
        el('div', { class: 'form-group' },
          el('label', { class: 'label' }, 'Nächste Prüfung fällig am'),
          input),
        el('p', { style: 'color:var(--text-3);font-size:0.82rem;line-height:1.4' },
          'An diesem Termin wird im Reiter „Termine“ erinnert und – wenn Geräteprüfungen aktiviert sind – eine Benachrichtigung gesendet.')),
      el('div', { class: 'modal__foot' },
        current
          ? el('button', { class: 'btn btn--danger', onclick: () => { store.setPartCheckDate(device.id, part.key, null); toast('Termin entfernt'); close(); } }, 'Löschen')
          : el('button', { class: 'btn btn--ghost', onclick: close }, 'Abbrechen'),
        el('button', { class: 'btn btn--primary', onclick: () => {
          if (!input.value) { close(); return; }
          store.setPartCheckDate(device.id, part.key, fromDateInput(input.value));
          toast('Gespeichert');
          close();
        } }, 'Speichern')),
    );
    return modal;
  });
}

function moveDeviceModal(device) {
  const locations = store.getLocations();
  openModal((close) => {
    const modal = el('div', { class: 'modal' });
    const chosen = { id: device.locationId || null };

    const list = el('div', { class: 'checklist' });
    [{ id: null, name: 'Ohne Standort' }, ...locations].forEach((o) => {
      const radio = el('input', { type: 'radio', name: 'loc', checked: (device.locationId || null) === o.id });
      radio.addEventListener('change', () => { if (radio.checked) chosen.id = o.id; });
      list.append(el('label', { class: 'check-row' }, radio, el('span', { class: 'check-row__name' }, o.name)));
    });

    modal.append(
      el('div', { class: 'modal__head' },
        el('div', { class: 'modal__title' }, 'Standort wählen'),
        el('button', { class: 'modal__close', onclick: close, 'aria-label': 'Schließen' }, iconEl(icons.x))),
      el('div', { class: 'modal__body' },
        locations.length
          ? el('div', { class: 'form-group' }, list)
          : el('p', { style: 'color:var(--text-2);line-height:1.5' }, 'Es gibt noch keine Standorte. Lege zuerst im Reiter „Geräte“ über + einen Standort an.')),
      el('div', { class: 'modal__foot' },
        el('button', { class: 'btn btn--ghost', onclick: close }, 'Abbrechen'),
        el('button', { class: 'btn btn--primary', onclick: () => {
          store.updateDevice(device.id, { locationId: chosen.id });
          toast('Verschoben');
          close();
        } }, 'Übernehmen')),
    );
    return modal;
  });
}

function addInspectionModal(device) {
  const stateVal = { current: 'passed' };
  const pressureVal = { current: 300 };
  openModal((close) => {
    const modal = el('div', { class: 'modal' });

    const dateInput = el('input', { class: 'input', type: 'date', value: toDateInput(new Date()) });

    const segButtons = {};
    const seg = el('div', { class: 'seg' });
    Object.entries(STATE_META).forEach(([key, meta]) => {
      const btn = el('button', { type: 'button', class: `seg__opt ${meta.color}` + (key === 'passed' ? ' active' : ''), onclick: () => {
        stateVal.current = key;
        Object.values(segButtons).forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
      } }, iconEl(meta.icon), meta.short);
      segButtons[key] = btn;
      seg.append(btn);
    });

    const range = el('input', { type: 'range', min: '0', max: '350', step: '10', value: '300' });
    const rangeVal = el('div', { class: 'range-val' }, '300 bar');
    range.addEventListener('input', () => { pressureVal.current = +range.value; rangeVal.textContent = range.value + ' bar'; });

    const notes = el('textarea', { class: 'textarea', placeholder: 'Optional' });

    modal.append(
      el('div', { class: 'modal__head' },
        el('div', { class: 'modal__title' }, 'Prüfung hinzufügen'),
        el('button', { class: 'modal__close', onclick: close, 'aria-label': 'Schließen' }, iconEl(icons.x))),
      el('div', { class: 'modal__body' },
        el('div', { class: 'form-group' }, el('label', { class: 'label' }, 'Datum'), dateInput),
        el('div', { class: 'form-group' }, el('label', { class: 'label' }, 'Zustand'), seg),
        el('div', { class: 'form-group' }, el('label', { class: 'label' }, 'Druck'),
          el('div', { class: 'range-row' }, range, rangeVal)),
        el('div', { class: 'form-group' }, el('label', { class: 'label' }, 'Notizen'), notes),
      ),
      el('div', { class: 'modal__foot' },
        el('button', { class: 'btn btn--ghost', onclick: close }, 'Abbrechen'),
        el('button', { class: 'btn btn--primary', onclick: () => {
          store.addInspection(device.id, {
            state: stateVal.current,
            pressure: pressureVal.current,
            notes: notes.value.trim(),
            date: fromDateInput(dateInput.value),
          });
          toast('Prüfung hinzugefügt');
          close();
        } }, 'Hinzufügen')),
    );
    return modal;
  });
}

/* ============================================================
   PERSONS — list
   ============================================================ */

function personListView() {
  const gate = remoteGate('persons', icons.person);
  if (gate) return { title: 'Personen', node: gate };

  const persons = store.getPersons();
  const addBtn = el('button', { class: 'icon-btn', 'aria-label': 'Person hinzufügen', onclick: openAddPerson }, iconEl(icons.plus));

  const node = el('div', {});
  if (!persons.length) {
    node.append(emptyState(icons.person, 'Noch keine Personen. Tippe auf +, um eine Person hinzuzufügen.'));
    return { title: 'Personen', actions: [addBtn], node };
  }

  const fit = persons.filter((p) => isFit(p));
  const unfit = persons.filter((p) => !isFit(p));

  const section = (label, list, ids) => {
    node.append(el('div', { class: 'section-title' }, label));
    if (!list.length) {
      node.append(el('div', { class: 'card' }, el('div', { class: 'empty', style: 'padding:20px' }, '—')));
      return;
    }
    const listEl = el('div', { class: 'list' });
    list.forEach((p) => {
      listEl.append(el('a', { class: 'list__row', href: `#/persons/${p.id}`, dataset: { id: p.id } },
        el('span', { class: `dot ${isFit(p) ? 'green' : 'red'}` }),
        el('div', { class: 'row__main' }, el('div', { class: 'row__title' }, p.firstName + ' ' + p.lastName)),
        chevron()));
    });
    node.append(el('div', { class: 'card' }, listEl));
  };

  section('Tauglich', fit);
  section('Nicht tauglich', unfit);

  return { title: 'Personen', actions: [addBtn], node };
}

function openAddPerson() {
  formModal({
    title: 'Person hinzufügen',
    fields: [
      { key: 'firstName', label: 'Vorname', placeholder: 'Erforderlich', required: true },
      { key: 'lastName', label: 'Nachname', placeholder: 'Erforderlich', required: true },
    ],
    submitLabel: 'Hinzufügen',
    onSubmit: (v) => {
      const p = store.addPerson(v.firstName.trim(), v.lastName.trim());
      toast('Person hinzugefügt');
      go(`#/persons/${p.id}`);
    },
  });
}

/* ============================================================
   PERSONS — detail
   ============================================================ */

const REQ_STATUS_COLOR = { valid: 'green', expired: 'red', redundant: 'gray' };
const REQ_STATUS_LABEL = { valid: 'Gültig', expired: 'Abgelaufen', redundant: 'Nicht Erforderlich' };

function personDetailView(id) {
  const person = store.getPerson(id);
  if (!person) return notFoundView('Person nicht gefunden', '#/persons');

  const fit = isFit(person);
  const node = el('div', {});

  // General — name with fitness status on the right (per TODO #3).
  node.append(el('div', { class: 'section-title' }, 'Allgemein'));
  node.append(el('div', { class: 'card' },
    el('button', { class: 'field', onclick: () => editPersonName(person) },
      el('span', { class: 'field__label' }, 'Name'),
      el('div', { class: 'field__value', style: 'display:flex;align-items:center;gap:10px' },
        el('span', {}, person.firstName + ' ' + person.lastName),
        el('span', { class: `pill ${fit ? 'green' : 'red'}` },
          iconEl(fit ? icons.check : icons.x), fit ? 'Tauglich' : 'Nicht tauglich'),
      ))));

  // Nachweise
  node.append(el('div', { class: 'section-title' }, 'Nachweise'));
  const card = el('div', { class: 'card' });
  REQUIREMENTS.forEach((req) => {
    const status = requirementStatus(person, req.id);
    const value = person[req.field];
    card.append(el('button', { class: 'field', onclick: () => editPersonDate(person, req) },
      el('span', { class: `dot ${REQ_STATUS_COLOR[status]}`, title: REQ_STATUS_LABEL[status] }),
      el('div', { class: 'field__body' },
        el('div', {}, req.title),
        !value && el('div', { class: 'field__hint' }, 'Nicht erfasst')),
      el('div', { class: 'field__value' + (value ? '' : ' muted') }, value ? formatDateShort(value) : '—'),
      el('span', { class: 'row__chevron', style: 'margin-left:8px' }, iconEl(icons.chevronRight)),
    ));
  });
  node.append(card);

  node.append(el('div', { style: 'margin-top:28px' },
    el('button', { class: 'btn btn--danger btn--block', onclick: async () => {
      if (await confirmDialog({ title: 'Person löschen?', message: `„${person.firstName} ${person.lastName}“ wird unwiderruflich gelöscht.`, confirmLabel: 'Löschen', danger: true })) {
        store.deletePerson(person.id);
        toast('Person gelöscht');
        go('#/persons');
      }
    } }, iconEl(icons.trash), 'Person löschen')));

  return { title: person.firstName + ' ' + person.lastName, back: true, node };
}

function editPersonName(person) {
  formModal({
    title: 'Namen editieren',
    fields: [
      { key: 'firstName', label: 'Vorname', value: person.firstName, required: true },
      { key: 'lastName', label: 'Nachname', value: person.lastName, required: true },
    ],
    submitLabel: 'Speichern',
    onSubmit: (v) => { store.updatePerson(person.id, { firstName: v.firstName.trim(), lastName: v.lastName.trim() }); toast('Gespeichert'); },
  });
}

function editPersonDate(person, req) {
  const current = person[req.field];
  openModal((close) => {
    const modal = el('div', { class: 'modal' });
    const input = el('input', { class: 'input', type: 'date', value: current ? toDateInput(current) : '' });
    input.style.fontSize = '1.05rem';
    modal.append(
      el('div', { class: 'modal__head' },
        el('div', { class: 'modal__title' }, req.title),
        el('button', { class: 'modal__close', onclick: close, 'aria-label': 'Schließen' }, iconEl(icons.x))),
      el('div', { class: 'modal__body' },
        el('div', { class: 'form-group' },
          el('label', { class: 'label' }, 'Nachweisdatum'),
          input),
        el('p', { style: 'color:var(--text-3);font-size:0.82rem;line-height:1.4' },
          `Gültigkeit: ${req.years} ${req.years === 1 ? 'Jahr' : 'Jahre'}.` +
          (current ? ` Läuft ab am ${formatDateLong(addYearsStr(current, req.years))}.` : '')),
      ),
      el('div', { class: 'modal__foot' },
        current ? el('button', { class: 'btn btn--danger', onclick: () => { store.updatePerson(person.id, { [req.field]: null }); toast('Zurückgesetzt'); close(); } }, 'Löschen') : el('button', { class: 'btn btn--ghost', onclick: close }, 'Abbrechen'),
        el('button', { class: 'btn btn--primary', onclick: () => {
          if (!input.value) { close(); return; }
          store.updatePerson(person.id, { [req.field]: fromDateInput(input.value) });
          toast('Gespeichert');
          close();
        } }, 'Speichern')),
    );
    return modal;
  });
}

function addYearsStr(dateStr, years) {
  const d = new Date(dateStr); d.setFullYear(d.getFullYear() + years); return d;
}

/* ============================================================
   Veranstaltung eintragen (modal) — opened from the Termine tab
   ============================================================ */

function openAddEvent() {
  const persons = store.getPersons();
  if (!persons.length) {
    confirmDialog({ title: 'Keine Personen', message: 'Lege zuerst Personen an, bevor du eine Veranstaltung einträgst.', confirmLabel: 'OK' });
    return;
  }

  const selected = new Set();
  openModal((close) => {
    const modal = el('div', { class: 'modal' });

    const typeSelect = el('select', { class: 'select' },
      ...EVENT_TYPES.map((t) => el('option', { value: t.id }, t.title)));

    const dateInput = el('input', { class: 'input', type: 'date', value: toDateInput(new Date()) });

    const countLabel = el('span', { class: 'checklist__count' }, '0 ausgewählt');
    const updateCount = () => { countLabel.textContent = `${selected.size} von ${persons.length} ausgewählt`; };

    const checklist = el('div', { class: 'checklist' });
    const boxes = [];
    persons.forEach((p) => {
      const cb = el('input', { type: 'checkbox' });
      boxes.push(cb);
      cb.addEventListener('change', () => {
        if (cb.checked) selected.add(p.id); else selected.delete(p.id);
        updateCount();
      });
      checklist.append(el('label', { class: 'check-row' },
        cb, el('span', { class: 'check-row__name' }, p.firstName + ' ' + p.lastName)));
    });

    const toggleAll = el('button', { type: 'button', class: 'btn btn--subtle checklist__all', onclick: () => {
      const selectAll = selected.size !== persons.length;
      selected.clear();
      boxes.forEach((cb, i) => {
        cb.checked = selectAll;
        if (selectAll) selected.add(persons[i].id);
      });
      updateCount();
    } }, 'Alle');
    updateCount();

    const submit = () => {
      if (!dateInput.value) { dateInput.focus(); return; }
      if (selected.size === 0) { toast('Bitte mindestens eine Person auswählen'); return; }
      const n = selected.size;
      store.addEvent({ type: typeSelect.value, date: fromDateInput(dateInput.value), participantIds: [...selected] });
      toast(`Veranstaltung eingetragen — ${n} ${n === 1 ? 'Tauglichkeit' : 'Tauglichkeiten'} aktualisiert`);
      close();
    };

    modal.append(
      el('div', { class: 'modal__head' },
        el('div', { class: 'modal__title' }, 'Veranstaltung eintragen'),
        el('button', { class: 'modal__close', onclick: close, 'aria-label': 'Schließen' }, iconEl(icons.x))),
      el('div', { class: 'modal__body' },
        el('div', { class: 'form-group' }, el('label', { class: 'label' }, 'Art der Veranstaltung'), typeSelect),
        el('div', { class: 'form-group' }, el('label', { class: 'label' }, 'Datum'), dateInput),
        el('div', { class: 'form-group' },
          el('div', { class: 'checklist__head' },
            el('label', { class: 'label', style: 'margin-bottom:0' }, 'Teilnehmende'),
            countLabel, toggleAll),
          checklist),
        el('p', { style: 'color:var(--text-3);font-size:0.82rem;line-height:1.4' },
          'Bei allen ausgewählten Personen wird das jeweilige Nachweisdatum auf das Veranstaltungsdatum gesetzt.'),
      ),
      el('div', { class: 'modal__foot' },
        el('button', { class: 'btn btn--ghost', onclick: close }, 'Abbrechen'),
        el('button', { class: 'btn btn--primary', onclick: submit }, 'Eintragen')),
    );
    return modal;
  });
}

/* ============================================================
   APPOINTMENTS
   ============================================================ */

function appointmentEntries() {
  const now = new Date();
  const monthAhead = new Date(now); monthAhead.setMonth(monthAhead.getMonth() + 1);

  const persons = [];
  for (const p of store.getPersons()) {
    const name = p.firstName + ' ' + p.lastName;
    for (const req of deadlineRequirements(p)) {
      if (!req.expiry) {
        persons.push({ severity: 'overdue', title: name, detail: `${req.title} — nicht erfasst`, date: null });
      } else if (req.expiry < now) {
        persons.push({ severity: 'overdue', title: name, detail: `${req.title} — abgelaufen am ${formatDate(req.expiry)}`, date: req.expiry });
      } else if (req.expiry <= monthAhead) {
        persons.push({ severity: 'soon', title: name, detail: `${req.title} — läuft ab am ${formatDate(req.expiry)}`, date: req.expiry });
      }
    }
  }

  const devices = [];
  for (const d of store.getDevices()) {
    const last = store.lastInspectionDate(d);
    if (!last) {
      devices.push({ severity: 'overdue', title: d.deviceName, detail: 'Noch keine Prüfung durchgeführt', date: null });
      continue;
    }
    const monthLater = new Date(last); monthLater.setMonth(monthLater.getMonth() + 1);
    if (now > monthLater) {
      devices.push({ severity: 'overdue', title: d.deviceName, detail: `Letzte Prüfung am ${formatDate(last)} — über einen Monat her`, date: last });
    } else {
      const weekBefore = new Date(monthLater); weekBefore.setDate(weekBefore.getDate() - 7);
      if (now >= weekBefore) {
        devices.push({ severity: 'soon', title: d.deviceName, detail: `Prüfung fällig am ${formatDate(monthLater)}`, date: monthLater });
      }
    }
  }

  // Part inspection-due dates (Maske / Lungenautomat / Flasche).
  for (const d of store.getDevices()) {
    for (const chk of store.devicePartChecks(d)) {
      const due = new Date(chk.date);
      if (due < now) {
        devices.push({ severity: 'overdue', title: d.deviceName, detail: `${chk.label}-Prüfung überfällig — Termin war am ${formatDate(due)}`, date: due });
      } else if (due <= monthAhead) {
        devices.push({ severity: 'soon', title: d.deviceName, detail: `${chk.label}-Prüfung fällig am ${formatDate(due)}`, date: due });
      }
    }
  }

  const cmp = (a, b) => {
    if (a.severity !== b.severity) return a.severity === 'overdue' ? -1 : 1;
    if (a.date && b.date) return a.date - b.date;
    if (!a.date && b.date) return 1;
    if (a.date && !b.date) return -1;
    return a.title.localeCompare(b.title);
  };
  return { persons: persons.sort(cmp), devices: devices.sort(cmp) };
}

function appointmentsCount() {
  const { persons, devices } = appointmentEntries();
  return persons.length + devices.length;
}

function appointmentsView() {
  const { persons, devices } = appointmentEntries();
  const node = el('div', {});
  const addBtn = el('button', { class: 'icon-btn', 'aria-label': 'Veranstaltung eintragen', onclick: openAddEvent }, iconEl(icons.plus));

  const deadlineRow = (e) => el('div', { class: 'list__row list__row--static', style: 'align-items:flex-start' },
    el('span', { class: `dot ${e.severity === 'overdue' ? 'red' : 'amber'}`, style: 'margin-top:5px' }),
    el('div', { class: 'row__main' },
      el('div', { class: 'row__title', style: 'font-weight:600' }, e.title),
      el('div', { class: 'row__sub', style: 'white-space:normal' }, e.detail)));

  const buildSection = (label, entries, emptyText) => {
    node.append(el('div', { class: 'section-title' }, label));
    const card = el('div', { class: 'card' });
    if (!entries.length) {
      card.append(el('div', { class: 'empty', style: 'padding:22px' }, emptyText));
    } else {
      const list = el('div', { class: 'list' });
      entries.forEach((e) => list.append(deadlineRow(e)));
      card.append(list);
    }
    node.append(card);
  };

  // Warn when a remote area can't be reached (its items may be missing here).
  const offline = [['Geräte', 'devices'], ['Personen', 'persons']]
    .filter(([, a]) => store.areaMode(a) === 'remote' && store.areaError(a))
    .map(([label]) => label);
  if (offline.length) {
    node.append(el('div', { class: 'remote-banner' },
      iconEl(icons.warning),
      el('div', {}, `Keine Datenbankverbindung für ${offline.join(' & ')}. Diese Erinnerungen können unvollständig sein.`)));
  }

  buildSection('Personen', persons, 'Keine anstehenden Tauglichkeiten');
  buildSection('Geräte', devices, 'Keine anstehenden Prüfungen');

  return { title: 'Termine', actions: [addBtn], node };
}

/* ============================================================
   SETTINGS
   ============================================================ */

function settingsView() {
  const settings = store.getSettings();
  const node = el('div', {});

  // Install banner
  if (deferredInstall) {
    node.append(el('div', { class: 'install-banner' },
      iconEl(icons.install),
      el('div', { class: 'install-banner__txt' }, 'AGTScan als App installieren für schnellen Zugriff und Offline-Nutzung.'),
      el('button', { class: 'btn btn--primary', onclick: promptInstall }, 'Installieren')));
  }

  // Notifications
  node.append(el('div', { class: 'section-title' }, 'Benachrichtigungen'));
  const notifCard = el('div', { class: 'card' });
  notifCard.append(
    toggleRow('Geräteprüfungen', settings.deviceNotifications, async (val) => {
      store.updateSettings({ deviceNotifications: val });
      if (val) await requestNotificationPermission();
    }),
    toggleRow('Tauglichkeiten', settings.personNotifications, async (val) => {
      store.updateSettings({ personNotifications: val });
      if (val) await requestNotificationPermission();
    }),
  );
  node.append(notifCard);
  node.append(el('p', { style: 'color:var(--text-3);font-size:0.78rem;margin:8px 4px 0;line-height:1.4' },
    'Hinweis: Erinnerungen werden beim Öffnen der App geprüft und angezeigt.'));

  // Storage (local / remote per area)
  storageSettings(node);

  // Data
  node.append(el('div', { class: 'section-title' }, 'Daten'));
  const dataCard = el('div', { class: 'card' });
  const neutralAction = (iconSvg, label, onclick) => {
    const ic = iconEl(iconSvg); ic.style.color = 'var(--accent)';
    return el('button', { class: 'list__action', style: 'color:var(--text)', onclick }, ic, label);
  };
  dataCard.append(
    neutralAction(icons.download, 'FeuerOn Import', openImport),
    el('button', { class: 'list__action', style: 'color:var(--red)', onclick: async () => {
      if (await confirmDialog({ title: 'Alle Daten löschen?', message: 'Alle Geräte und Personen werden unwiderruflich gelöscht.', confirmLabel: 'Löschen', danger: true })) {
        store.deleteAllData();
        toast('Alle Daten gelöscht');
      }
    } }, iconEl(icons.trash), 'Alle Daten löschen'),
  );
  node.append(dataCard);

  // Info
  node.append(el('div', { class: 'section-title' }, 'Info'));
  node.append(el('div', { class: 'card' },
    el('div', { class: 'field field--static' },
      el('span', { class: 'field__label' }, 'Version'),
      el('span', { class: 'field__value' }, '1.1.0')),
    el('div', { class: 'field field--static' },
      el('span', { class: 'field__label' }, 'Geräte'),
      el('span', { class: 'field__value' }, String(store.getDevices().length))),
    el('div', { class: 'field field--static' },
      el('span', { class: 'field__label' }, 'Personen'),
      el('span', { class: 'field__value' }, String(store.getPersons().length))),
  ));

  return { title: 'Einstellungen', node };
}

/* ---- Storage settings (lokal / remote je Bereich) ---- */

function storageSettings(node) {
  const sc = store.getStorageConfig();

  node.append(el('div', { class: 'section-title' }, 'Speicherung'));
  const card = el('div', { class: 'card' });
  card.append(storageRow('Geräte', 'devices'), storageRow('Personen', 'persons'));
  node.append(card);

  const anyRemote = sc.devices === 'remote' || sc.persons === 'remote';
  if (!anyRemote) {
    node.append(el('p', { style: 'color:var(--text-3);font-size:0.78rem;margin:8px 4px 0;line-height:1.4' },
      'Beim Umschalten auf „Remote“ bleiben die lokalen Daten erhalten und erscheinen wieder, sobald du zurück auf „Lokal“ stellst.'));
    return;
  }

  // Connection fields
  node.append(el('div', { class: 'section-title' }, 'Remote-Verbindung'));
  const connCard = el('div', { class: 'card', style: 'padding:16px' });

  const mkField = (label, value, { type = 'text', placeholder = '' } = {}) => {
    const inp = el('input', { class: 'input', type, value: value || '', placeholder });
    connCard.append(el('div', { class: 'form-group' }, el('label', { class: 'label' }, label), inp));
    return inp;
  };
  const fProxy = mkField('Server-URL (Proxy)', sc.conn.proxyUrl, { placeholder: 'https://dein-proxy.example.com' });
  const fPg = mkField('Postgres-URL', sc.conn.pgUrl, { placeholder: 'postgresql://host:5432/datenbank' });
  const fUser = mkField('Benutzername', sc.conn.user, { placeholder: 'db-user' });
  const fPass = mkField('Passwort', sc.conn.password, { type: 'password', placeholder: '••••••••' });
  const read = () => ({ proxyUrl: fProxy.value.trim(), pgUrl: fPg.value.trim(), user: fUser.value, password: fPass.value });

  connCard.append(el('div', { style: 'display:flex;gap:10px;margin-top:4px' },
    el('button', { class: 'btn btn--ghost', style: 'flex:1', onclick: async () => {
      const r = await store.testConnection(read());
      toast(r.ok ? 'Verbindung erfolgreich' : 'Verbindung fehlgeschlagen: ' + (r.error || ''));
    } }, 'Verbindung testen'),
    el('button', { class: 'btn btn--primary', style: 'flex:1', onclick: () => {
      store.setConnection(read());
      toast('Verbindung gespeichert');
    } }, 'Speichern & verbinden')));
  node.append(connCard);

  // Per-area connection status / error detail
  const statusLines = [];
  for (const [label, area] of [['Geräte', 'devices'], ['Personen', 'persons']]) {
    if (store.areaMode(area) !== 'remote') continue;
    const err = store.areaError(area);
    const loading = store.areaLoading(area);
    const txt = loading ? 'verbinde…' : err ? ('Fehler — ' + err) : 'verbunden';
    statusLines.push(el('div', { style: `font-size:0.82rem;line-height:1.5;color:${err ? 'var(--red)' : 'var(--text-2)'}` },
      `${label}: ${txt}`));
  }
  if (statusLines.length) node.append(el('div', { style: 'margin:10px 4px 0' }, ...statusLines));

  node.append(el('p', { style: 'color:var(--text-3);font-size:0.78rem;margin:8px 4px 0;line-height:1.4' },
    'Ein Browser kann Postgres nicht direkt ansprechen. Die Daten laufen über einen kleinen Proxy-Server (Ordner „server/“), der die Postgres-Verbindung herstellt. Die lokalen Daten bleiben beim Umschalten erhalten.'));
}

function storageRow(label, area) {
  const remote = store.areaMode(area) === 'remote';
  const input = el('input', { type: 'checkbox', checked: remote });
  input.addEventListener('change', () => store.setStorageMode(area, input.checked ? 'remote' : 'local'));
  const sw = el('label', { class: 'switch' }, input, el('span', { class: 'switch__slider' }));

  let status;
  if (!remote) status = el('span', { class: 'store-status' }, 'Lokal gespeichert');
  else if (store.areaLoading(area)) status = el('span', { class: 'store-status' }, 'Verbinde…');
  else if (store.areaError(area)) status = el('span', { class: 'store-status store-status--err' }, 'Remote — keine Verbindung');
  else status = el('span', { class: 'store-status store-status--ok' }, 'Remote — verbunden');

  return el('div', { class: 'toggle-row' },
    el('div', { style: 'display:flex;flex-direction:column;gap:3px' }, el('span', {}, label), status),
    sw);
}

function toggleRow(label, checked, onChange) {
  const input = el('input', { type: 'checkbox', checked });
  input.addEventListener('change', () => onChange(input.checked));
  return el('div', { class: 'toggle-row' },
    el('span', {}, label),
    el('label', { class: 'switch' }, input, el('span', { class: 'switch__slider' })));
}

function openImport() {
  const input = el('input', { type: 'file', accept: '.csv,text/csv', style: 'display:none' });
  input.addEventListener('change', async () => {
    const file = input.files[0];
    if (!file) return;
    try {
      let text = await file.text();
      // FeuerOn exports may be Latin-1; if UTF-8 decoding produced replacement chars, re-decode.
      if (text.includes('�')) {
        const buf = await file.arrayBuffer();
        text = new TextDecoder('iso-8859-1').decode(buf);
      }
      const parsed = parseFeuerOn(text);
      store.importPersons(parsed);
      toast(`${parsed.length} Personen importiert`);
    } catch (err) {
      confirmDialog({ title: 'Import fehlgeschlagen', message: err.message || String(err), confirmLabel: 'OK' });
    }
  });
  document.body.append(input);
  input.click();
  setTimeout(() => input.remove(), 1000);
}

/* ============================================================
   Generic form modal
   ============================================================ */

function formModal({ title, fields, submitLabel, onSubmit }) {
  openModal((close) => {
    const modal = el('div', { class: 'modal' });
    const inputs = {};
    const body = el('div', { class: 'modal__body' });
    fields.forEach((f) => {
      const input = el('input', { class: 'input', type: 'text', value: f.value || '', placeholder: f.placeholder || '' });
      inputs[f.key] = input;
      body.append(el('div', { class: 'form-group' }, el('label', { class: 'label' }, f.label), input));
    });

    const submit = () => {
      const values = {};
      for (const f of fields) {
        const v = inputs[f.key].value.trim();
        if (f.required && !v) { inputs[f.key].focus(); return; }
        values[f.key] = inputs[f.key].value;
      }
      onSubmit(values);
      close();
    };
    body.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });

    modal.append(
      el('div', { class: 'modal__head' },
        el('div', { class: 'modal__title' }, title),
        el('button', { class: 'modal__close', onclick: close, 'aria-label': 'Schließen' }, iconEl(icons.x))),
      body,
      el('div', { class: 'modal__foot' },
        el('button', { class: 'btn btn--ghost', onclick: close }, 'Abbrechen'),
        el('button', { class: 'btn btn--primary', onclick: submit }, submitLabel)),
    );
    return modal;
  });
}

/* ============================================================
   Scan modal (barcode + manual entry)
   ============================================================ */

function scanModal({ title, current, onSubmit, submitLabel = 'Übernehmen', hint }) {
  openModal((close) => {
    const modal = el('div', { class: 'modal modal--wide' });
    const manual = el('input', { class: 'input', type: 'text', value: current || '', placeholder: 'Nummer eingeben oder scannen' });

    const scanArea = el('div', {});
    let stopScanner = null;

    const finish = (value) => {
      if (stopScanner) stopScanner();
      onSubmit(value);
      close();
    };

    const cleanup = () => { if (stopScanner) stopScanner(); };

    if (scannerSupported()) {
      const video = el('video', { class: '', muted: true, autoplay: true, playsinline: true });
      const scanner = el('div', { class: 'scanner' }, video,
        el('div', { class: 'scanner__frame' }),
        el('div', { class: 'scanner__hint' }, 'Barcode im Rahmen positionieren'));
      scanArea.append(scanner);
      startScanner(video, (value) => { manual.value = value; finish(value); }, (err) => {
        scanner.replaceChildren(el('div', { class: 'scanner__error' },
          'Kamera nicht verfügbar. Bitte Nummer manuell eingeben.'));
      }).then((stop) => { stopScanner = stop; }).catch(() => {});
    } else {
      scanArea.append(el('div', { class: 'card', style: 'padding:16px;margin-bottom:14px;color:var(--text-2);font-size:0.88rem;display:flex;gap:10px;align-items:center' },
        iconEl(icons.info), 'Barcode-Scanner wird auf diesem Gerät nicht unterstützt. Bitte die Nummer manuell eingeben.'));
    }

    modal.append(
      el('div', { class: 'modal__head' },
        el('div', { class: 'modal__title' }, title),
        el('button', { class: 'modal__close', onclick: () => { cleanup(); close(); }, 'aria-label': 'Schließen' }, iconEl(icons.x))),
      el('div', { class: 'modal__body' }, scanArea,
        hint && el('p', { style: 'color:var(--text-3);font-size:0.82rem;line-height:1.4;margin-bottom:12px' }, hint),
        el('div', { class: 'form-group' }, el('label', { class: 'label' }, 'Gerätenummer'), manual)),
      el('div', { class: 'modal__foot' },
        el('button', { class: 'btn btn--ghost', onclick: () => { cleanup(); close(); } }, 'Abbrechen'),
        el('button', { class: 'btn btn--primary', onclick: () => finish(manual.value.trim()) }, submitLabel)),
    );
    return modal;
  }, { onClose: () => {} });
}

/* ============================================================
   Scan lookup — open scanner, jump to the matching device
   ============================================================ */

function openScanLookup() {
  scanModal({
    title: 'Barcode scannen',
    current: '',
    submitLabel: 'Suchen',
    hint: 'Scanne eine Teilenummer (Maske, Lungenautomat oder Flasche), um das zugehörige Gerät zu öffnen.',
    onSubmit: (value) => {
      const code = (value || '').trim();
      if (!code) return;
      const device = store.findDeviceByPartNumber(code);
      if (device) {
        go(`#/devices/${device.id}`);
      } else {
        toast('Nummer konnte nicht gefunden werden');
      }
    },
  });
}

/* ============================================================
   Not-found
   ============================================================ */

function notFoundView(text, back) {
  return {
    title: 'Nicht gefunden', back: true,
    node: el('div', {}, emptyState(icons.inbox, text),
      el('div', { style: 'text-align:center' }, el('a', { class: 'btn btn--ghost', href: back }, 'Zurück'))),
  };
}

/* ============================================================
   PWA install prompt
   ============================================================ */

let deferredInstall = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstall = e;
  if (currentRoute().section === 'settings') render();
});
async function promptInstall() {
  if (!deferredInstall) return;
  deferredInstall.prompt();
  await deferredInstall.userChoice;
  deferredInstall = null;
  render();
}

/* ============================================================
   Init
   ============================================================ */

function init() {
  buildShell();

  // Save scroll position per view.
  window.addEventListener('scroll', () => { scrollMemory[location.hash] = window.scrollY; }, { passive: true });

  store.subscribe(() => render());
  window.addEventListener('hashchange', () => render());

  if (!location.hash) location.replace('#/devices');
  render();

  // Deadline check on load.
  const due = checkDeadlines();
  if (due.length) toast(`${due.length} anstehende ${due.length === 1 ? 'Erinnerung' : 'Erinnerungen'} — siehe Termine`);

  // Service worker.
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  }
}

init();
