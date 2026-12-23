// Yard Count, phone-only mode (Android APK).
// Does the same job as server.js, but inside the app: the data stays on this phone (IndexedDB).
// index.html sends its calls here instead of to the server when window.KDC_LOCAL exists.
(function () {
'use strict';
const pad = (n, w = 2) => String(n).padStart(w, '0');
function now() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}
const isBike = type => /(^|[^A-Z])MC$/i.test(String(type || '').trim());
const fail = (status, message) => { throw { status, message }; };
const clone = x => JSON.parse(JSON.stringify(x));

/* ---------- storage: one record in IndexedDB, saved after every change ---------- */
const NAME = 'kdc-yard-local', STORE = 'kv';
let db = null, idb = null;
const fresh = () => ({ v: 1, merges: {}, seq: {}, me: null, showrooms: [], imports: [], vehicles: [], sessions: [], items: [], ops: {}, qty: [], corrections: [], exports: [] });
const nid = k => (db.seq[k] = (db.seq[k] || 0) + 1);
function openIdb() {
  return new Promise((ok, bad) => {
    const r = indexedDB.open(NAME, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => ok(r.result); r.onerror = () => bad(r.error);
  });
}
async function load() {
  if (db) return;
  const read = async () => {
    idb = await openIdb();
    return new Promise((ok, bad) => { const q = idb.transaction(STORE).objectStore(STORE).get('db'); q.onsuccess = () => ok(q.result); q.onerror = () => bad(q.error); });
  };
  let had = false;
  try { had = localStorage.getItem(NAME + ':idb') === '1'; } catch (e) {}
  try {
    try { db = await read(); } catch (e) { db = await read(); }
    // ask the browser not to clear the counts when it needs space
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  } catch (e) {
    idb = null;
    // this device has saved counts but can't read them right now: never start empty over them
    if (had) fail(503, 'Could not open the saved counts. Close the app and open it again. Nothing was deleted.');
    try { db = JSON.parse(localStorage.getItem(NAME)); } catch (e2) { db = null; }
  }
  if (!db) db = fresh();
}
function save() {
  const put = () => new Promise((ok, bad) => {
    const tx = idb.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(db, 'db');
    tx.oncomplete = () => { try { localStorage.setItem(NAME + ':idb', '1'); } catch (e) {} ok(); };
    tx.onerror = () => bad(tx.error); tx.onabort = () => bad(tx.error);
  });
  // iPadOS can close the storage while the app is in the background: open it again and retry
  if (idb) return put().catch(async () => { idb = await openIdb(); return put(); }).catch(() => fail(507, 'Could not save on this phone. Is the storage full?'));
  try { localStorage.setItem(NAME, JSON.stringify(db)); } catch (e) { fail(507, 'Could not save on this phone. Is the storage full?'); }
}

/* ---------- lookups ---------- */
const roomById = () => new Map(db.showrooms.map(s => [s.id, s]));
const vehById = () => new Map(db.vehicles.map(v => [v.id, v]));
// The list in use is the file the cars marked in_erp came from. No such cars = the list was deleted (or never uploaded).
const currentImport = () => {
  let id = 0;
  for (const v of db.vehicles) if (v.in_erp && v.last_import_id > id) id = v.last_import_id;
  return db.imports.find(i => i.id === id) || null;
};
function sessionOf(sid) {
  const s = db.sessions.find(x => x.id === sid);
  if (!s) fail(404, 'Count not found');
  return s;
}
const sessionOut = s => ({ ...s, started_by_name: s.started_by_name || (db.me && db.me.display_name) || '', closed_by_name: s.closed_by_name || null });
function itemOut(it, V) {
  const v = V.get(it.vehicle_id) || {};
  const wrong = it.found && it.actual_showroom_id != null && it.expected_showroom_id != null && it.actual_showroom_id !== it.expected_showroom_id ? 1 : 0;
  return { id: it.id, vehicle_id: it.vehicle_id, expected_showroom_id: it.expected_showroom_id, expected_erp_status: it.expected_erp_status, found: it.found,
    actual_showroom_id: it.actual_showroom_id, is_wrong_park: wrong, checked_by: it.checked_by, checked_by_name: it.checked_by_name || null, checked_at: it.checked_at,
    note: it.note, row_version: it.row_version, updated_at: it.updated_at, frame_no: v.frame_no, frame_last4: String(v.frame_no || '').slice(-4),
    engine_no: v.engine_no, maker: v.maker, car_type: v.car_type, model: v.model, color: v.color, gear: v.gear, booking_no: v.booking_no };
}
const isWrong = it => !!(it.found && it.actual_showroom_id != null && it.expected_showroom_id != null && it.actual_showroom_id !== it.expected_showroom_id);
function liveTotals(sid) {
  let total = 0, found = 0, wrong = 0;
  for (const it of db.items) if (it.session_id === sid) { total++; if (it.found) found++; if (isWrong(it)) wrong++; }
  for (const q of db.qty) if (q.session_id === sid) { total += q.expected; found += Math.min(q.counted, q.expected); }
  return { total, found, missing: total - found, wrong };
}

/* ---------- ERP import ---------- */
const VFIELDS = ['engine_no', 'maker', 'car_type', 'model', 'color', 'gear', 'new_used', 'erp_status', 'booking_no'];
function cleanRows(rows) {
  if (!Array.isArray(rows) || !rows.length) fail(400, 'The file has no cars');
  const seen = new Set(), out = [];
  for (const r of rows) {
    const f = String(r && r.frame_no || '').trim().toUpperCase();
    if (!f || f.length > 30 || seen.has(f)) continue;
    seen.add(f);
    const o = { frame_no: f, showroom: String(r.showroom || '').trim().slice(0, 50) };
    for (const k of VFIELDS) o[k] = String(r[k] ?? '').trim().slice(0, k === 'model' ? 100 : 50) || null;
    out.push(o);
  }
  if (!out.length) fail(400, 'No frame numbers found');
  return splitRooms(out);
}
// Cars and motorbikes of one showroom are counted separately, like the "TP CAR" and "TP MC." sheets of the ERP report:
// a showroom with both becomes "<code> CAR" and "<code> MC". The Main sheet itself only says "TP".
const roomKinds = rows => {
  const m = new Map();
  for (const r of rows) if (r.showroom) m.set(r.showroom, (m.get(r.showroom) || new Set()).add(isBike(r.car_type) ? 'MC' : 'CAR'));
  return m;
};
function splitRooms(rows) {
  const kinds = roomKinds(rows);
  for (const r of rows) if (r.showroom && kinds.get(r.showroom).size > 1) r.showroom += isBike(r.car_type) ? ' MC' : ' CAR';
  return rows;
}
// Where a showroom went when a new file splits it or joins it back: { CAR: code, MC: code }, or null if it is unchanged or gone.
function roomMoves(code, kinds) {
  if (kinds.has(code)) return null;
  const m = code.match(/^(.*) (CAR|MC)$/), base = m ? m[1] : code, to = {};
  for (const k of m ? [m[2]] : ['CAR', 'MC']) {
    if (kinds.has(base + ' ' + k)) to[k] = base + ' ' + k;
    else if (kinds.has(base) && kinds.get(base).has(k)) to[k] = base;
  }
  return Object.keys(to).length ? to : null;
}
function diffImport(rows) {
  const R = roomById();
  const cur = new Map(db.vehicles.map(v => [v.frame_no, { ...v, showroom: v.showroom_id != null && R.get(v.showroom_id) ? R.get(v.showroom_id).code : null }]));
  const res = { added: [], updated: [], returned: [], removed: [], unchanged: 0 };
  const inFile = new Set();
  for (const r of rows) {
    inFile.add(r.frame_no);
    const v = cur.get(r.frame_no);
    if (!v) { res.added.push({ r }); continue; }
    const fields = [];
    if ((v.showroom || '') !== (r.showroom || '')) fields.push({ field: 'showroom', old: v.showroom, new: r.showroom || null });
    for (const k of VFIELDS) if ((v[k] || null) !== (r[k] || null)) fields.push({ field: k, old: v[k], new: r[k] });
    if (!v.in_erp) res.returned.push({ r, v, fields });
    else if (fields.length) res.updated.push({ r, v, fields });
    else res.unchanged++;
  }
  for (const v of cur.values()) if (v.in_erp && !inFile.has(v.frame_no)) res.removed.push({ v });
  return res;
}
// The showrooms in a new file, biggest first, for picking where to count on the upload screen. counting = already in an open count.
function roomsOf(rows, openCodes) {
  const kinds = roomKinds(rows), n = new Map(), busy = new Set();
  for (const r of rows) if (r.showroom) n.set(r.showroom, (n.get(r.showroom) || 0) + 1);
  for (const c of openCodes) for (const x of [c, ...Object.values(roomMoves(c, kinds) || {})]) busy.add(x);
  return [...n].map(([code, cars]) => ({ code, cars, counting: busy.has(code) })).sort((a, b) => b.cars - a.cars || a.code.localeCompare(b.code));
}
function previewOf(d, sha) {
  const short = x => ({ frame_no: (x.r || x.v).frame_no, model: (x.r || x.v).model, showroom: x.r ? x.r.showroom : x.v.showroom,
    fields: (x.fields || []).map(f => ({ field: f.field, old: f.old, new: f.new })) });
  const cur = currentImport();
  const same = cur && db.imports.filter(i => sha && i.file_sha256 === sha).sort((a, b) => b.id - a.id)[0];
  return {
    new_count: d.added.length, updated_count: d.updated.length + d.returned.length, removed_count: d.removed.length, unchanged_count: d.unchanged,
    changes: [
      ...d.added.slice(0, 300).map(x => ({ type: 'new', ...short(x) })),
      ...d.updated.slice(0, 300).map(x => ({ type: 'updated', ...short(x) })),
      ...d.returned.slice(0, 300).map(x => ({ type: 'returned', ...short(x) })),
      ...d.removed.slice(0, 300).map(x => ({ type: 'removed', ...short(x) }))],
    same_file: same ? { file_name: same.file_name, erp_date: same.erp_date, imported_at: same.imported_at } : null,
    first_import: !cur
  };
}
function showroomId(code, t) {
  if (!code) return null;
  const s = db.showrooms.find(x => x.code === code);
  if (s) return s.id;
  const id = nid('showrooms');
  db.showrooms.push({ id, code, name: null, is_in_transit: /shipping/i.test(code) ? 1 : 0, sort_order: 0, is_active: 1, created_at: t, updated_at: t });
  return id;
}
function doImport(body) {
  const rows = cleanRows(body.rows);
  const erpDate = String(body.erp_date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(erpDate)) fail(400, 'ERP report date is missing');
  const t = now(), d = diffImport(rows);
  const imp = nid('imports');
  db.imports.push({ id: imp, file_name: String(body.file_name || 'ERP.xlsx').slice(0, 255), file_sha256: String(body.file_sha256 || '').slice(0, 64), erp_date: erpDate,
    row_count: rows.length, new_count: d.added.length, updated_count: d.updated.length + d.returned.length, removed_count: d.removed.length,
    column_map: body.column_map || {}, imported_by: 1, imported_at: t });
  const set = (v, r) => { for (const k of VFIELDS) v[k] = r[k]; v.showroom_id = showroomId(r.showroom, t); v.in_erp = 1; v.last_import_id = imp; v.updated_at = t; };
  for (const { r } of d.added) {
    const v = { id: nid('vehicles'), frame_no: r.frame_no, first_import_id: imp, created_at: t };
    set(v, r); db.vehicles.push(v);
  }
  const V = new Map(db.vehicles.map(v => [v.frame_no, v]));
  for (const x of [...d.updated, ...d.returned]) set(V.get(x.r.frame_no), x.r);
  for (const r of rows) V.get(r.frame_no).last_import_id = imp;
  for (const { v } of d.removed) { const x = V.get(v.frame_no); x.in_erp = 0; x.updated_at = t; }
  followRooms(rows, t, body.update_open !== false);
  // corrections waiting for the ERP are done once the ERP shows the new showroom
  const byId = vehById();
  let applied = 0;
  for (const c of db.corrections) {
    const v = byId.get(c.vehicle_id);
    if (c.status === 'pending_erp' && v && v.showroom_id === c.to_showroom_id) { c.status = 'applied'; c.resolved_import_id = imp; c.resolved_at = t; applied++; }
  }
  const sync = body.update_open === false ? { sessions: 0, added: 0, removed: 0 } : syncOpenSessions(imp, erpDate, t);
  return { id: imp, rows: rows.length, corrections_applied: applied, open_updated: sync };
}
// Same as server.js: open counts and waiting corrections follow a showroom that was split or joined back.
function followRooms(rows, t, updateOpen) {
  const kinds = roomKinds(rows), R = roomById();
  const autoName = ids => { const c = ids.map(i => R.get(i).code).sort(); return c.length > 3 ? c.slice(0, 3).join(', ') + ` +${c.length - 3}` : c.join(', '); };
  for (const room of [...db.showrooms]) {
    const to = roomMoves(room.code, kinds);
    room.is_active = to ? 0 : 1; // a replaced code stays for old reports but is not offered any more
    if (!to) continue;
    const car = to.CAR ? showroomId(to.CAR, t) : null, ids = [...new Set(Object.values(to).map(c => showroomId(c, t)))];
    if (car) for (const c of db.corrections) if (c.status === 'pending_erp') {
      if (c.from_showroom_id === room.id) c.from_showroom_id = car;
      if (c.to_showroom_id === room.id) c.to_showroom_id = car;
    }
    if (!updateOpen) continue;
    const open = db.sessions.filter(s => s.status === 'open'), openIds = new Set(open.map(s => s.id));
    if (car) for (const it of db.items) if (openIds.has(it.session_id) && (it.expected_showroom_id === room.id || it.actual_showroom_id === room.id)) {
      if (it.expected_showroom_id === room.id) it.expected_showroom_id = car;
      if (it.actual_showroom_id === room.id) it.actual_showroom_id = car;
      it.updated_at = t;
    }
    for (const s of open) if (s.showroom_ids.includes(room.id)) {
      const auto = s.name === autoName(s.showroom_ids);
      const free = ids.filter(i => !open.some(o => o !== s && o.showroom_ids.includes(i)));
      s.showroom_ids = [...new Set([...s.showroom_ids.filter(i => i !== room.id), ...free])];
      if (auto && s.showroom_ids.length) s.name = autoName(s.showroom_ids);
    }
  }
}
// Same as server.js: deletes the ERP car list; counts and reports keep the cars they show.
function deleteImport(id) {
  const imp = currentImport();
  if (!imp || imp.id !== id) fail(409, 'The ERP list has changed. Open the home screen again.');
  const used = new Set([...db.items, ...db.corrections].map(x => x.vehicle_id)), t = now(), before = db.vehicles.length;
  const cars = db.vehicles.filter(v => v.in_erp).length;
  db.vehicles = db.vehicles.filter(v => used.has(v.id));
  for (const v of db.vehicles) if (v.in_erp) { v.in_erp = 0; v.updated_at = t; }
  const keep = new Set([...db.vehicles.flatMap(v => [v.first_import_id, v.last_import_id]), ...db.sessions.map(s => s.erp_import_id), ...db.corrections.map(c => c.resolved_import_id)]);
  db.imports = db.imports.filter(i => keep.has(i.id));
  return { ok: true, cars, removed: before - db.vehicles.length };
}
// Same as server.js: open counts move to the new list and keep their ticks.
function syncOpenSessions(imp, erpDate, t) {
  const res = { sessions: 0, added: 0, removed: 0 };
  for (const s of db.sessions) {
    if (s.status !== 'open') continue;
    syncSession(s, t, res);
    s.erp_import_id = imp; s.erp_date = erpDate;
    res.sessions++;
  }
  return res;
}
function syncSession(s, t, res) {
  {
    const rooms = new Set(s.showroom_ids);
    const want = db.vehicles.filter(v => v.in_erp && rooms.has(v.showroom_id));
    const cars = new Map(want.filter(v => !isBike(v.car_type)).map(v => [v.id, v]));
    const have = new Set();
    db.items = db.items.filter(it => {
      if (it.session_id !== s.id) return true;
      have.add(it.vehicle_id);
      const v = cars.get(it.vehicle_id);
      if (v) { if (it.expected_showroom_id !== v.showroom_id || it.expected_erp_status !== v.erp_status) Object.assign(it, { expected_showroom_id: v.showroom_id, expected_erp_status: v.erp_status, updated_at: t }); return true; }
      if (it.found) return true;
      res.removed++; return false;
    });
    for (const v of cars.values()) if (!have.has(v.id)) {
      db.items.push({ id: nid('items'), session_id: s.id, vehicle_id: v.id, expected_showroom_id: v.showroom_id, expected_erp_status: v.erp_status,
        found: 0, actual_showroom_id: null, checked_by: null, checked_by_name: null, checked_at: null, note: null, row_version: 0, updated_at: t });
      res.added++;
    }
    const bikes = new Map();
    for (const v of want) if (isBike(v.car_type)) { const k = v.model || '(no model)'; const b = bikes.get(k) || { maker: v.maker, n: 0 }; b.n++; bikes.set(k, b); }
    db.qty = db.qty.filter(q => q.session_id !== s.id || bikes.has(q.model) || q.counted);
    for (const q of db.qty) if (q.session_id === s.id && !bikes.has(q.model) && q.expected !== 0) { q.expected = 0; q.updated_at = t; }
    for (const [m, b] of bikes) {
      const q = db.qty.find(x => x.session_id === s.id && x.model === m);
      if (q) { if (q.expected !== b.n) { q.expected = b.n; q.updated_at = t; } }
      else db.qty.push({ session_id: s.id, model: m, maker: b.maker, expected: b.n, counted: 0, counted_by_name: null, counted_at: null, updated_at: t });
    }
  }
  return res;
}
function addShowrooms(sid, body) {
  const ids = [...new Set((body.showroom_ids || []).map(Number).filter(Boolean))];
  if (!ids.length) fail(400, 'Pick at least one showroom');
  const s = sessionOf(sid);
  if (s.status !== 'open') fail(409, 'This count is closed');
  if (!currentImport()) fail(400, 'Upload the ERP list first');
  const busy = db.sessions.find(x => x.status === 'open' && x.id !== sid && x.showroom_ids.some(i => ids.includes(i)));
  if (busy) throw { status: 409, message: 'busy', session_id: busy.id, session_name: busy.name };
  const R = roomById(), t = now(), before = liveTotals(sid).total;
  for (const i of ids) if (!R.has(i)) fail(400, 'Unknown showroom');
  s.showroom_ids = [...new Set([...s.showroom_ids, ...ids])];
  syncSession(s, t, { added: 0, removed: 0 });
  const codes = s.showroom_ids.map(i => R.get(i).code).sort();
  s.name = codes.length > 3 ? codes.slice(0, 3).join(', ') + ` +${codes.length - 3}` : codes.join(', ');
  return { id: sid, name: s.name, added: liveTotals(sid).total - before };
}

/* ---------- counts ---------- */
function createSession(body) {
  const ids = [...new Set((body.showroom_ids || []).map(Number).filter(Boolean))];
  if (!ids.length) fail(400, 'Pick at least one showroom');
  const imp = currentImport();
  if (!imp) fail(400, 'Upload the ERP list first');
  const busy = db.sessions.find(s => s.status === 'open' && s.showroom_ids.some(i => ids.includes(i)));
  if (busy) throw { status: 409, message: 'busy', session_id: busy.id, session_name: busy.name };
  const R = roomById(), t = now();
  const codes = ids.map(i => (R.get(i) || fail(400, 'Unknown showroom')).code).sort();
  const name = String(body.name || '').trim().slice(0, 150) || (codes.length > 3 ? codes.slice(0, 3).join(', ') + ` +${codes.length - 3}` : codes.join(', '));
  const sid = nid('sessions'), me = db.me;
  const idSet = new Set(ids), bikes = new Map();
  for (const v of db.vehicles) {
    if (!v.in_erp || !idSet.has(v.showroom_id)) continue;
    if (isBike(v.car_type)) { const k = v.model || '(no model)'; const b = bikes.get(k) || { maker: v.maker, n: 0 }; b.n++; bikes.set(k, b); }
    else db.items.push({ id: nid('items'), session_id: sid, vehicle_id: v.id, expected_showroom_id: v.showroom_id, expected_erp_status: v.erp_status,
      found: 0, actual_showroom_id: null, checked_by: null, checked_by_name: null, checked_at: null, note: null, row_version: 0, updated_at: t });
  }
  for (const [m, b] of bikes) db.qty.push({ session_id: sid, model: m, maker: b.maker, expected: b.n, counted: 0, counted_by_name: null, counted_at: null, updated_at: t });
  db.sessions.push({ id: sid, name, erp_import_id: imp.id, erp_date: imp.erp_date, status: 'open', total_cars: 0, found_count: 0, missing_count: 0, wrong_park_count: 0,
    started_by: me.id, started_by_name: me.display_name, started_at: t, closed_by: null, closed_by_name: null, closed_at: null, note: null, showroom_ids: ids });
  const tot = liveTotals(sid), s = sessionOf(sid);
  s.total_cars = tot.total; s.missing_count = tot.total;
  return { id: sid };
}
function applyEvents(sid, events) {
  const s = sessionOf(sid);
  if (s.status === 'closed') fail(409, 'This count is closed');
  if (!Array.isArray(events) || events.length > 500) fail(400, 'Bad events');
  const me = db.me, R = roomById(), changed = [];
  for (const e of events) {
    const op = String(e.client_op_id || '');
    if (!/^[A-Za-z0-9-]{8,40}$/.test(op) || db.ops[op]) continue; // already applied: resends are safe
    const dt = String(e.device_time || now()).slice(0, 23), t = now();
    if (e.action === 'set_qty') {
      const q = db.qty.find(x => x.session_id === sid && x.model === String(e.model || ''));
      if (!q) continue;
      db.ops[op] = sid;
      const n = Math.max(0, Math.min(9999, Math.round(Number(e.counted) || 0)));
      if (!q.counted_at || dt >= q.counted_at) Object.assign(q, { counted: n, counted_by_name: me.display_name, counted_at: dt, updated_at: t });
      continue;
    }
    if (!['mark_found', 'mark_not_found', 'set_showroom', 'set_note'].includes(e.action)) continue;
    const it = db.items.find(x => x.id === Number(e.item_id) && x.session_id === sid);
    if (!it) continue;
    const shId = e.showroom_id != null ? Number(e.showroom_id) : null;
    if (shId && !R.has(shId)) continue;
    db.ops[op] = sid;
    if (e.action === 'set_note') {
      it.note = String(e.note || '').slice(0, 500) || null; it.row_version++; it.updated_at = t;
    } else if (!it.checked_at || dt >= it.checked_at) {
      if (e.action === 'mark_not_found') Object.assign(it, { found: 0, actual_showroom_id: null });
      else Object.assign(it, { found: 1, actual_showroom_id: shId || it.expected_showroom_id });
      Object.assign(it, { checked_by: me.id, checked_by_name: me.display_name, checked_at: dt, updated_at: t }); it.row_version++;
    }
    changed.push(it);
  }
  return changed;
}
function resolveMerged(sid) { for (let i = 0; i < 20 && db.merges && db.merges[sid]; i++) sid = db.merges[sid]; return sid; }
function mergeSessions(into, from) {
  const a = sessionOf(into), b = sessionOf(from);
  if (a.id === b.id) fail(400, 'Same count');
  if (a.status !== 'open' || b.status !== 'open') fail(409, 'Only open counts can be merged');
  const t = now(), before = liveTotals(into).total;
  a.showroom_ids = [...new Set([...a.showroom_ids, ...b.showroom_ids])];
  for (const it of db.items) if (it.session_id === from) { it.session_id = into; it.updated_at = t; }
  for (const k of Object.keys(db.ops)) if (db.ops[k] === from) db.ops[k] = into;
  for (const q of db.qty.filter(q => q.session_id === from)) {
    const x = db.qty.find(z => z.session_id === into && z.model === q.model);
    if (x) { const late = [x, q].filter(z => z.counted_at).sort((m, n) => (m.counted_at > n.counted_at ? 1 : -1)).pop();
      Object.assign(x, { expected: x.expected + q.expected, counted: x.counted + q.counted, counted_by_name: late ? late.counted_by_name : null, counted_at: late ? late.counted_at : null, updated_at: t }); }
    else db.qty.push({ ...q, session_id: into, updated_at: t });
  }
  db.qty = db.qty.filter(q => q.session_id !== from);
  for (const x of db.exports) if (x.session_id === from) x.session_id = into;
  db.sessions = db.sessions.filter(x => x.id !== from);
  (db.merges = db.merges || {})[from] = into;
  const R = roomById(), codes = a.showroom_ids.map(i => R.get(i).code).sort();
  a.name = codes.length > 3 ? codes.slice(0, 3).join(', ') + ` +${codes.length - 3}` : codes.join(', ');
  return { id: into, name: a.name, added: liveTotals(into).total - before, from_name: b.name };
}
function deleteSession(sid) {
  const s = sessionOf(sid);
  if (s.status !== 'open') fail(409, 'Only an open count can be deleted');
  db.items = db.items.filter(i => i.session_id !== sid);
  db.qty = db.qty.filter(q => q.session_id !== sid);
  db.exports = db.exports.filter(x => x.session_id !== sid);
  db.corrections = db.corrections.filter(c => c.session_id !== sid);
  for (const k of Object.keys(db.ops)) if (db.ops[k] === sid) delete db.ops[k];
  db.sessions = db.sessions.filter(x => x.id !== sid);
  return { ok: true };
}
function closeSession(sid) {
  const s = sessionOf(sid);
  if (s.status === 'closed') fail(409, 'Already closed');
  const t = now(), tot = liveTotals(sid), me = db.me;
  Object.assign(s, { status: 'closed', closed_by: me.id, closed_by_name: me.display_name, closed_at: t, total_cars: tot.total, found_count: tot.found, missing_count: tot.missing, wrong_park_count: tot.wrong });
  for (const it of db.items) {
    if (it.session_id !== sid || !isWrong(it)) continue;
    if (db.corrections.some(c => c.session_id === sid && c.vehicle_id === it.vehicle_id)) continue;
    db.corrections.push({ id: nid('corrections'), session_id: sid, vehicle_id: it.vehicle_id, from_showroom_id: it.expected_showroom_id, to_showroom_id: it.actual_showroom_id,
      status: 'pending_erp', created_at: t, exported_at: null, resolved_import_id: null, resolved_at: null });
  }
  return tot;
}

/* ---------- the same addresses as server.js ---------- */
async function call(method, url, body) {
  await load();
  body = body ? clone(body) : {};
  const [path, query] = String(url).split('?');
  const p = path.split('/').filter(Boolean), R = p.join('/'), M = method;
  const params = new URLSearchParams(query || '');
  const me = db.me;

  if (R === 'status' && M === 'GET') return { has_users: !!me, me: me && clone(me), time: now() };
  if (R === 'setup' && M === 'POST') {
    const name = String(body.display_name || '').trim().slice(0, 100);
    if (!name) fail(400, 'Type your name');
    db.me = { id: 1, username: 'phone', display_name: name, role: 'admin', language: body.language === 'en' ? 'en' : 'lo', is_active: true };
    await save();
    return { token: 'local', me: clone(db.me) };
  }
  if (R === 'login' && M === 'POST') { if (!me) fail(401, 'Set up first'); return { token: 'local', me: clone(me) }; }
  if (R === 'logout' && M === 'POST') return { ok: true };
  if (!me) fail(401, 'Set up first');

  if (R === 'me' && M === 'PUT') {
    if (body.language === 'en' || body.language === 'lo') me.language = body.language;
    const n = String(body.display_name || '').trim().slice(0, 100);
    if (n) me.display_name = n;
    await save();
    return { me: clone(me) };
  }
  if (R === 'users' && M === 'GET') return { users: [clone(me)] };

  if (R === 'home' && M === 'GET') {
    const imp = currentImport(), cars = new Map();
    for (const v of db.vehicles) if (v.in_erp && v.showroom_id != null) cars.set(v.showroom_id, (cars.get(v.showroom_id) || 0) + 1);
    const showrooms = db.showrooms.filter(s => s.is_active).map(s => ({ id: s.id, code: s.code, is_in_transit: s.is_in_transit, cars: cars.get(s.id) || 0 }))
      .sort((a, b) => b.cars - a.cars || a.code.localeCompare(b.code));
    const key = s => s.closed_at || s.started_at;
    const sessions = db.sessions.slice().sort((a, b) => (a.status === 'closed') - (b.status === 'closed') || (key(b) > key(a)) - (key(b) < key(a))).slice(0, 40).map(s => {
      const o = { id: s.id, name: s.name, status: s.status, erp_date: s.erp_date, started_at: s.started_at, closed_at: s.closed_at, total_cars: s.total_cars, found_count: s.found_count,
        missing_count: s.missing_count, wrong_park_count: s.wrong_park_count, started_by_name: sessionOut(s).started_by_name };
      if (s.status === 'open') o.showroom_ids = s.showroom_ids.slice();
      if (s.status === 'open') { const tt = liveTotals(s.id); Object.assign(o, { total_cars: tt.total, found_count: tt.found, missing_count: tt.missing, wrong_park_count: tt.wrong }); }
      return o;
    });
    return clone({ import: imp ? { ...imp, imported_by_name: me.display_name } : null, showrooms, sessions });
  }
  if (R === 'showrooms' && M === 'GET') return { showrooms: db.showrooms.map(s => ({ id: s.id, code: s.code, is_in_transit: s.is_in_transit, is_active: s.is_active })).sort((a, b) => a.code.localeCompare(b.code)) };

  if (p[0] === 'import' && M === 'POST') {
    if (p[1] === 'preview') {
      const rows = cleanRows(body.rows), byId = roomById();
      const open = db.sessions.filter(s => s.status === 'open').flatMap(s => s.showroom_ids.map(i => byId.get(i).code));
      return clone({ ...previewOf(diffImport(rows), String(body.file_sha256 || '')), rooms: roomsOf(rows, open) });
    }
    if (p.length === 1) { const r = doImport(body); await save(); return r; }
    if (p[2] === 'delete') { const r = deleteImport(Number(p[1])); await save(); return r; }
  }

  if (p[0] === 'sessions') {
    if (p.length === 1 && M === 'POST') { const r = createSession(body); await save(); return r; }
    let sid = Number(p[1]);
    const into = resolveMerged(sid);
    if (into !== sid) {
      if (p[2] === 'events' && M === 'POST') sid = into;
      else throw { status: 404, message: 'This count was merged into another', merged_into: into };
    }
    if (p[2] === 'merge' && M === 'POST') { const r = mergeSessions(sid, resolveMerged(Number(body.from_session_id))); await save(); return r; }
    if (p.length === 2 && M === 'GET') {
      const s = sessionOf(sid), V = vehById();
      return clone({ session: sessionOut(s), items: db.items.filter(i => i.session_id === sid).map(i => itemOut(i, V)),
        qty: db.qty.filter(q => q.session_id === sid).sort((a, b) => b.expected - a.expected), server_time: now() });
    }
    if (p[2] === 'changes' && M === 'GET') {
      const since = String(params.get('since') || ''), s = sessionOf(sid), t = now(), V = vehById();
      return clone({ session: sessionOut(s), items: db.items.filter(i => i.session_id === sid && i.updated_at >= since).map(i => itemOut(i, V)),
        qty: db.qty.filter(q => q.session_id === sid && q.updated_at >= since), server_time: t });
    }
    if (p[2] === 'events' && M === 'POST') {
      const changed = applyEvents(sid, body.events);
      await save();
      const V = vehById();
      return clone({ ok: true, items: changed.map(i => itemOut(i, V)) });
    }
    if (p[2] === 'close' && M === 'POST') { const r = closeSession(sid); await save(); return r; }
    if (p[2] === 'showrooms' && M === 'POST') { const r = addShowrooms(sid, body); await save(); return r; }
    if (p[2] === 'delete' && M === 'POST') { const r = deleteSession(sid); await save(); return r; }
    if (p[2] === 'corrections' && M === 'GET') {
      const V = vehById(), Rm = roomById();
      const code = id => (Rm.get(id) || {}).code || null;
      return clone({ corrections: db.corrections.filter(c => c.session_id === sid).map(c => {
        const v = V.get(c.vehicle_id) || {}, it = db.items.find(i => i.session_id === sid && i.vehicle_id === c.vehicle_id) || {};
        return { id: c.id, status: c.status, exported_at: c.exported_at, frame_no: v.frame_no, model: v.model, color: v.color, from_code: code(c.from_showroom_id),
          to_code: code(c.to_showroom_id), checked_at: it.checked_at, note: it.note, checked_by_name: it.checked_by_name };
      }).sort((a, b) => String(a.frame_no).slice(-4).localeCompare(String(b.frame_no).slice(-4))) });
    }
    if (p[2] === 'exports' && M === 'POST') {
      const kind = ['excel', 'pdf', 'corrections'].includes(body.kind) ? body.kind : fail(400, 'Bad kind');
      if (kind === 'corrections') for (const c of db.corrections) if (c.session_id === sid && c.status === 'pending_erp') c.exported_at = now();
      db.exports.push({ id: nid('exports'), session_id: sid, kind, file_name: String(body.file_name || '').slice(0, 255), created_at: now() });
      await save();
      return { ok: true };
    }
  }
  fail(404, 'Not found');
}

// Phone-only mode: inside the Android app, on the GitHub Pages demo, or with ?local=1 on a computer
const DEMO = /.github.io$/.test(location.hostname) || /[?&]demo=1/.test(location.search);
if (DEMO || location.hostname === 'appassets.androidplatform.net' || /[?&]local=1/.test(location.search)) window.KDC_LOCAL = { call, demo: DEMO, sampleRows };

// Made-up ERP rows for the public demo. Not real stock.
function sampleRows(version) {
  const rooms = ['YARD-A', 'YARD-B', 'SR-NORTH', 'SR-SOUTH', 'Shipping(CAR)'];
  const cars = [['Maker A', 'PU', 'Pickup 2.4 4x4', 'AT'], ['Maker A', 'SUV', 'SUV 7-seat 2.0', 'AT'], ['Maker B', 'PC', 'City sedan 1.5', 'CVT'],
    ['Maker B', 'PC', 'Hatchback 1.2', 'MT'], ['Maker C', 'VAN', 'Van 12-seat', 'MT'], ['Maker C', 'TRK', 'Light truck 3.0', 'MT']];
  const colors = ['White', 'Black', 'Silver', 'Grey', 'Red', 'Blue'];
  const statuses = ['Available', 'Available', 'Available', 'Booked', 'Reserved'];
  let seed = 20261209;
  const rnd = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
  const rows = [], used = new Set();
  for (let i = 0; i < 180; i++) {
    const c = cars[rnd(cars.length)], prefix = ['MR0', 'KNA', 'MP1'][cars.indexOf(c) % 3];
    let f; do { f = prefix + 'DEMO' + String(10 + rnd(89)) + 'XA' + String(100000 + rnd(899999)); } while (used.has(f));
    used.add(f);
    const st = statuses[rnd(statuses.length)];
    rows.push({ frame_no: f, engine_no: 'EN' + String(1000000 + rnd(8999999)), maker: c[0], car_type: c[1], model: c[2], color: colors[rnd(colors.length)], gear: c[3],
      new_used: 'NEW', showroom: rooms[i < 12 ? 4 : rnd(4)], erp_status: st, booking_no: st === 'Booked' ? 'BK-' + String(1000 + rnd(8999)) : '' });
  }
  for (let i = 0; i < 40; i++) {
    const m = i % 3 ? 'E-Scooter S1' : 'E-Scooter X2';
    rows.push({ frame_no: 'EVSDEMO' + String(1000000000 + i * 7), maker: 'Maker E', car_type: 'EV MC', model: m, color: colors[i % 4], gear: 'AT', new_used: 'NEW',
      showroom: i < 25 ? 'YARD-A' : 'SR-NORTH', erp_status: 'Available', booking_no: '' });
  }
  if (version === 2) {
    // a newer ERP file: 15 cars sold, 12 new, 10 moved to another showroom, a few new bookings
    const cars2 = rows.slice(12, 180);
    const sold = new Set(cars2.filter((_, i) => i % 11 === 3).slice(0, 15).map(r => r.frame_no));
    const out = rows.filter(r => !sold.has(r.frame_no)).map(r => ({ ...r }));
    out.filter(r => r.car_type !== 'EV MC' && r.showroom !== 'Shipping(CAR)').filter((_, i) => i % 13 === 5).slice(0, 10)
      .forEach(r => { r.showroom = rooms[(rooms.indexOf(r.showroom) + 1) % 4]; });
    out.filter((r, i) => r.erp_status === 'Available' && i % 17 === 2).slice(0, 6).forEach(r => { r.erp_status = 'Booked'; r.booking_no = 'BK-' + String(1000 + rnd(8999)); });
    for (let i = 0; i < 12; i++) {
      const c = cars[rnd(cars.length)];
      out.push({ frame_no: 'MR0DEMO' + String(10 + rnd(89)) + 'XB' + String(100000 + rnd(899999)), engine_no: 'EN' + String(1000000 + rnd(8999999)), maker: c[0], car_type: c[1],
        model: c[2], color: colors[rnd(colors.length)], gear: c[3], new_used: 'NEW', showroom: rooms[rnd(4)], erp_status: 'Available', booking_no: '' });
    }
    for (let i = 0; i < 5; i++) out.push({ frame_no: 'EVSDEMO' + String(2000000000 + i * 7), maker: 'Maker E', car_type: 'EV MC', model: 'E-Scooter S1', color: 'White', gear: 'AT', new_used: 'NEW', showroom: 'YARD-A', erp_status: 'Available', booking_no: '' });
    return out;
  }
  return rows;
}
})();
