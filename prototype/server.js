// Yard Stock Count – server (v2).
// No packages needed: Node 22.5+ with built-in SQLite.
//   node server.js   -> http://localhost:8080
// Data is kept in data-v2.sqlite next to this file.
// The tables follow 20261209_Yard_Count_DB_Schema.sql (MySQL) so the move to MySQL
// later is a change of connection, not of design. Additions for this server:
//   auth_tokens (phone logins) and count_qty (motorbikes counted by quantity).
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT) || 8080;
const PUB = path.join(__dirname, 'public');
const db = new DatabaseSync(process.env.DB_FILE || path.join(__dirname, 'data-v2.sqlite'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'checker' CHECK (role IN ('admin','checker','manager')),
  language TEXT NOT NULL DEFAULT 'lo' CHECK (language IN ('en','lo')),
  is_active INTEGER NOT NULL DEFAULT 1,
  last_login_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS auth_tokens (
  token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL, last_seen_at TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS showrooms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE, name TEXT, location TEXT,
  is_in_transit INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS erp_imports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  file_name TEXT NOT NULL, file_sha256 TEXT NOT NULL, erp_date TEXT NOT NULL,
  row_count INTEGER NOT NULL DEFAULT 0, new_count INTEGER NOT NULL DEFAULT 0,
  updated_count INTEGER NOT NULL DEFAULT 0, removed_count INTEGER NOT NULL DEFAULT 0,
  column_map TEXT, imported_by INTEGER NOT NULL REFERENCES users(id), imported_at TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS vehicles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  frame_no TEXT NOT NULL UNIQUE,
  frame_last4 TEXT GENERATED ALWAYS AS (substr(frame_no, -4)) STORED,
  engine_no TEXT, maker TEXT, car_type TEXT, model TEXT, color TEXT, gear TEXT, new_used TEXT,
  showroom_id INTEGER REFERENCES showrooms(id), erp_status TEXT, booking_no TEXT,
  in_erp INTEGER NOT NULL DEFAULT 1,
  first_import_id INTEGER NOT NULL REFERENCES erp_imports(id),
  last_import_id INTEGER NOT NULL REFERENCES erp_imports(id),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS ix_vehicles_last4 ON vehicles(frame_last4);
CREATE INDEX IF NOT EXISTS ix_vehicles_showroom ON vehicles(showroom_id, in_erp);

CREATE TABLE IF NOT EXISTS vehicle_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  import_id INTEGER NOT NULL REFERENCES erp_imports(id),
  vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
  change_type TEXT NOT NULL CHECK (change_type IN ('new','updated','removed','returned')),
  field_name TEXT, old_value TEXT, new_value TEXT);
CREATE INDEX IF NOT EXISTS ix_vchanges_import ON vehicle_changes(import_id);

CREATE TABLE IF NOT EXISTS count_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, erp_import_id INTEGER NOT NULL REFERENCES erp_imports(id), erp_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  total_cars INTEGER NOT NULL DEFAULT 0, found_count INTEGER NOT NULL DEFAULT 0,
  missing_count INTEGER NOT NULL DEFAULT 0, wrong_park_count INTEGER NOT NULL DEFAULT 0,
  started_by INTEGER NOT NULL REFERENCES users(id), started_at TEXT NOT NULL,
  closed_by INTEGER REFERENCES users(id), closed_at TEXT, note TEXT);

CREATE TABLE IF NOT EXISTS count_session_showrooms (
  session_id INTEGER NOT NULL REFERENCES count_sessions(id) ON DELETE CASCADE,
  showroom_id INTEGER NOT NULL REFERENCES showrooms(id),
  PRIMARY KEY (session_id, showroom_id));

CREATE TABLE IF NOT EXISTS count_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL REFERENCES count_sessions(id) ON DELETE CASCADE,
  vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
  expected_showroom_id INTEGER REFERENCES showrooms(id), expected_erp_status TEXT,
  found INTEGER NOT NULL DEFAULT 0,
  actual_showroom_id INTEGER REFERENCES showrooms(id),
  is_wrong_park INTEGER GENERATED ALWAYS AS (
    found = 1 AND actual_showroom_id IS NOT NULL AND expected_showroom_id IS NOT NULL
    AND actual_showroom_id <> expected_showroom_id) STORED,
  checked_by INTEGER REFERENCES users(id), checked_at TEXT, note TEXT, photo_url TEXT,
  row_version INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
  UNIQUE (session_id, vehicle_id));
CREATE INDEX IF NOT EXISTS ix_items_session_upd ON count_items(session_id, updated_at);

CREATE TABLE IF NOT EXISTS count_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_op_id TEXT NOT NULL UNIQUE,
  session_id INTEGER NOT NULL REFERENCES count_sessions(id) ON DELETE CASCADE,
  item_id INTEGER REFERENCES count_items(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  action TEXT NOT NULL CHECK (action IN ('mark_found','mark_not_found','set_showroom','set_note','add_extra','set_qty')),
  showroom_id INTEGER REFERENCES showrooms(id), note TEXT,
  device_time TEXT NOT NULL, received_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS ix_events_session_time ON count_events(session_id, device_time);

CREATE TABLE IF NOT EXISTS count_qty (
  session_id INTEGER NOT NULL REFERENCES count_sessions(id) ON DELETE CASCADE,
  model TEXT NOT NULL, maker TEXT, expected INTEGER NOT NULL DEFAULT 0,
  counted INTEGER NOT NULL DEFAULT 0, counted_by INTEGER REFERENCES users(id), counted_at TEXT,
  updated_at TEXT NOT NULL, PRIMARY KEY (session_id, model));

CREATE TABLE IF NOT EXISTS showroom_corrections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL REFERENCES count_sessions(id),
  vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
  from_showroom_id INTEGER REFERENCES showrooms(id), to_showroom_id INTEGER NOT NULL REFERENCES showrooms(id),
  status TEXT NOT NULL DEFAULT 'pending_erp' CHECK (status IN ('pending_erp','applied','dismissed')),
  created_by INTEGER NOT NULL REFERENCES users(id), created_at TEXT NOT NULL,
  exported_at TEXT, resolved_import_id INTEGER REFERENCES erp_imports(id), resolved_at TEXT,
  UNIQUE (session_id, vehicle_id));

CREATE TABLE IF NOT EXISTS report_exports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL REFERENCES count_sessions(id),
  kind TEXT NOT NULL CHECK (kind IN ('excel','pdf','corrections')),
  file_name TEXT NOT NULL, file_url TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id), created_at TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS count_merges (
  from_session_id INTEGER PRIMARY KEY, into_session_id INTEGER NOT NULL, merged_at TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id), action TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id INTEGER,
  before_data TEXT, after_data TEXT, ip_address TEXT, created_at TEXT NOT NULL);
`);

/* ---------- helpers ---------- */
const pad = (n, w = 2) => String(n).padStart(w, '0');
// Local time with milliseconds: sorts as text, and is precise enough to poll for changes.
function now() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}
const isBike = type => /(^|[^A-Z])MC$/i.test(String(type || '').trim());
const one = (sql, ...a) => db.prepare(sql).get(...a);
const all = (sql, ...a) => db.prepare(sql).all(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);
function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}
class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const fail = (code, msg) => { throw new HttpError(code, msg); };
function audit(user, action, type, id, before, after, ip) {
  run('INSERT INTO audit_logs(user_id,action,entity_type,entity_id,before_data,after_data,ip_address,created_at) VALUES(?,?,?,?,?,?,?,?)',
    user ? user.id : null, action, type, id ?? null, before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null, ip || null, now());
}

/* ---------- passwords and logins ---------- */
function hashPw(pw) {
  const salt = crypto.randomBytes(16);
  return 'scrypt$' + salt.toString('base64') + '$' + crypto.scryptSync(String(pw), salt, 64).toString('base64');
}
function checkPw(pw, stored) {
  const [k, s, h] = String(stored).split('$');
  if (k !== 'scrypt' || !s || !h) return false;
  const a = crypto.scryptSync(String(pw), Buffer.from(s, 'base64'), 64), b = Buffer.from(h, 'base64');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function newToken(userId) {
  const t = crypto.randomBytes(24).toString('base64url');
  run('INSERT INTO auth_tokens(token,user_id,created_at,last_seen_at) VALUES(?,?,?,?)', t, userId, now(), now());
  return t;
}
const publicUser = u => u && { id: u.id, username: u.username, display_name: u.display_name, role: u.role, language: u.language, is_active: !!u.is_active };
function authUser(req) {
  const m = /^Bearer\s+(\S+)$/.exec(req.headers.authorization || '');
  if (!m) return null;
  const u = one('SELECT u.* FROM auth_tokens t JOIN users u ON u.id = t.user_id WHERE t.token = ?', m[1]);
  if (!u || !u.is_active) return null;
  u.token = m[1];
  return u;
}
const fails = new Map(); // username -> {n, until}
function checkPwStrength(pw) { if (String(pw || '').length < 6) fail(400, 'Password needs at least 6 characters'); }
function cleanUsername(s) {
  const u = String(s || '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{2,50}$/.test(u)) fail(400, 'Username: 2–50 letters, digits, dot, dash or underscore');
  return u;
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
// Compares a file with the vehicles table. Used for the preview and for the real import.
function diffImport(rows) {
  const cur = new Map(all('SELECT v.*, s.code AS showroom FROM vehicles v LEFT JOIN showrooms s ON s.id = v.showroom_id').map(v => [v.frame_no, v]));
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
  const same = cur && one('SELECT file_name, erp_date, imported_at FROM erp_imports WHERE file_sha256 = ? ORDER BY id DESC LIMIT 1', sha);
  return {
    new_count: d.added.length, updated_count: d.updated.length + d.returned.length, removed_count: d.removed.length, unchanged_count: d.unchanged,
    changes: [
      ...d.added.slice(0, 300).map(x => ({ type: 'new', ...short(x) })),
      ...d.updated.slice(0, 300).map(x => ({ type: 'updated', ...short(x) })),
      ...d.returned.slice(0, 300).map(x => ({ type: 'returned', ...short(x) })),
      ...d.removed.slice(0, 300).map(x => ({ type: 'removed', ...short(x) }))],
    same_file: same || null,
    first_import: !cur
  };
}
function showroomId(code, t) {
  if (!code) return null;
  const s = one('SELECT id FROM showrooms WHERE code = ?', code);
  if (s) return s.id;
  return Number(run('INSERT INTO showrooms(code,is_in_transit,created_at,updated_at) VALUES(?,?,?,?)', code, /shipping/i.test(code) ? 1 : 0, t, t).lastInsertRowid);
}
function doImport(user, body, ip) {
  const rows = cleanRows(body.rows);
  const erpDate = String(body.erp_date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(erpDate)) fail(400, 'ERP report date is missing');
  const sha = String(body.file_sha256 || '').slice(0, 64);
  return tx(() => {
    const t = now(), d = diffImport(rows);
    const imp = Number(run(`INSERT INTO erp_imports(file_name,file_sha256,erp_date,row_count,new_count,updated_count,removed_count,column_map,imported_by,imported_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`, String(body.file_name || 'ERP.xlsx').slice(0, 255), sha, erpDate, rows.length, d.added.length,
      d.updated.length + d.returned.length, d.removed.length, JSON.stringify(body.column_map || {}), user.id, t).lastInsertRowid);
    const ins = db.prepare(`INSERT INTO vehicles(frame_no,engine_no,maker,car_type,model,color,gear,new_used,showroom_id,erp_status,booking_no,in_erp,first_import_id,last_import_id,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?)`);
    const upd = db.prepare(`UPDATE vehicles SET engine_no=?,maker=?,car_type=?,model=?,color=?,gear=?,new_used=?,showroom_id=?,erp_status=?,booking_no=?,in_erp=1,last_import_id=?,updated_at=? WHERE id=?`);
    const touch = db.prepare('UPDATE vehicles SET last_import_id=? WHERE id=?');
    const chg = db.prepare('INSERT INTO vehicle_changes(import_id,vehicle_id,change_type,field_name,old_value,new_value) VALUES(?,?,?,?,?,?)');
    const vals = r => [r.engine_no, r.maker, r.car_type, r.model, r.color, r.gear, r.new_used, showroomId(r.showroom, t), r.erp_status, r.booking_no];
    for (const { r } of d.added) {
      const id = Number(ins.run(r.frame_no, ...vals(r), imp, imp, t, t).lastInsertRowid);
      chg.run(imp, id, 'new', null, null, null);
    }
    for (const x of [...d.updated, ...d.returned]) {
      upd.run(...vals(x.r), imp, t, x.v.id);
      if (!x.v.in_erp) chg.run(imp, x.v.id, 'returned', null, null, null);
      for (const f of x.fields) chg.run(imp, x.v.id, 'updated', f.field, f.old ?? null, f.new ?? null);
    }
    const unchangedIds = new Set([...d.added, ...d.updated, ...d.returned].map(x => x.r.frame_no));
    for (const r of rows) if (!unchangedIds.has(r.frame_no)) { const v = one('SELECT id FROM vehicles WHERE frame_no=?', r.frame_no); touch.run(imp, v.id); }
    for (const { v } of d.removed) {
      run('UPDATE vehicles SET in_erp=0, updated_at=? WHERE id=?', t, v.id);
      chg.run(imp, v.id, 'removed', null, null, null);
    }
    followRooms(rows, t, body.update_open !== false);
    // Corrections waiting for the ERP: done once the ERP shows the new showroom.
    const applied = run(`UPDATE showroom_corrections SET status='applied', resolved_import_id=?, resolved_at=?
      WHERE status='pending_erp' AND to_showroom_id = (SELECT showroom_id FROM vehicles WHERE vehicles.id = showroom_corrections.vehicle_id)`, imp, t).changes;
    const sync = body.update_open === false ? { sessions: 0, added: 0, removed: 0 } : syncOpenSessions(imp, erpDate, t);
    audit(user, 'erp.import', 'erp_import', imp, null, { file: body.file_name, erp_date: erpDate, rows: rows.length, new: d.added.length, removed: d.removed.length, corrections_applied: applied }, ip);
    return { id: imp, rows: rows.length, corrections_applied: Number(applied), open_updated: sync };
  });
}

// When a new file splits a showroom into "<code> CAR" and "<code> MC", or joins them back, open counts and
// waiting corrections follow it, so ticks don't turn into wrong parks.
function followRooms(rows, t, updateOpen) {
  const kinds = roomKinds(rows);
  const codesOf = sid => all('SELECT s.code FROM count_session_showrooms r JOIN showrooms s ON s.id=r.showroom_id WHERE r.session_id=?', sid).map(r => r.code).sort();
  for (const room of all('SELECT id, code FROM showrooms')) {
    const to = roomMoves(room.code, kinds);
    run('UPDATE showrooms SET is_active=? WHERE id=?', to ? 0 : 1, room.id); // a replaced code stays for old reports but is not offered any more
    if (!to) continue;
    const car = to.CAR ? showroomId(to.CAR, t) : null, ids = [...new Set(Object.values(to).map(c => showroomId(c, t)))];
    if (car) for (const f of ['from_showroom_id', 'to_showroom_id'])
      run(`UPDATE showroom_corrections SET ${f}=? WHERE ${f}=? AND status='pending_erp'`, car, room.id);
    if (!updateOpen) continue;
    if (car) for (const f of ['expected_showroom_id', 'actual_showroom_id'])
      run(`UPDATE count_items SET ${f}=?, updated_at=? WHERE ${f}=? AND session_id IN (SELECT id FROM count_sessions WHERE status='open')`, car, t, room.id);
    for (const s of all(`SELECT s.id, s.name FROM count_sessions s JOIN count_session_showrooms r ON r.session_id=s.id WHERE s.status='open' AND r.showroom_id=?`, room.id)) {
      const auto = s.name === countName(codesOf(s.id));
      run('DELETE FROM count_session_showrooms WHERE session_id=? AND showroom_id=?', s.id, room.id);
      for (const i of ids) if (!one(`SELECT 1 AS x FROM count_session_showrooms r JOIN count_sessions s ON s.id=r.session_id WHERE s.status='open' AND r.showroom_id=?`, i))
        run('INSERT INTO count_session_showrooms(session_id,showroom_id) VALUES(?,?)', s.id, i);
      const codes = codesOf(s.id);
      if (auto && codes.length) run('UPDATE count_sessions SET name=? WHERE id=?', countName(codes), s.id);
    }
  }
}

// The list in use is the file the cars marked in_erp came from. No such cars = the list was deleted (or never uploaded).
const currentImport = () => one(`SELECT i.*, u.display_name AS imported_by_name FROM erp_imports i JOIN users u ON u.id=i.imported_by
  WHERE i.id = (SELECT MAX(last_import_id) FROM vehicles WHERE in_erp=1)`) || null;
// Deletes the ERP car list. Counts, ticks, reports and corrections stay, so the cars they show are kept, only hidden.
function deleteImport(user, id, ip) {
  return tx(() => {
    const imp = currentImport();
    if (!imp || imp.id !== id) fail(409, 'The ERP list has changed. Open the home screen again.');
    const cars = one('SELECT COUNT(*) AS n FROM vehicles WHERE in_erp=1').n;
    run('DELETE FROM vehicle_changes');
    const removed = Number(run(`DELETE FROM vehicles WHERE id NOT IN (SELECT vehicle_id FROM count_items)
      AND id NOT IN (SELECT vehicle_id FROM showroom_corrections)`).changes);
    run('UPDATE vehicles SET in_erp=0, updated_at=? WHERE in_erp=1', now());
    run(`DELETE FROM erp_imports WHERE id NOT IN (SELECT first_import_id FROM vehicles) AND id NOT IN (SELECT last_import_id FROM vehicles)
      AND id NOT IN (SELECT erp_import_id FROM count_sessions)
      AND id NOT IN (SELECT resolved_import_id FROM showroom_corrections WHERE resolved_import_id IS NOT NULL)`);
    audit(user, 'erp.delete', 'erp_import', id, { file: imp.file_name, erp_date: imp.erp_date, cars }, null, ip);
    return { ok: true, cars, removed };
  });
}

/* ---------- counts ---------- */
// After an import, open counts move to the new list and keep their ticks:
// new cars in their showrooms are added, cars gone or moved away are removed unless already ticked,
// and the ERP showroom/status of the rest is refreshed. Motorbike totals per model are recomputed.
function syncOpenSessions(imp, erpDate, t) {
  const res = { sessions: 0, added: 0, removed: 0 };
  for (const s of all("SELECT id FROM count_sessions WHERE status='open'")) {
    syncSession(s.id, t, res);
    run('UPDATE count_sessions SET erp_import_id=?, erp_date=? WHERE id=?', imp, erpDate, s.id);
    res.sessions++;
  }
  return res;
}
// Makes one open count match its showrooms in the vehicles table, keeping every tick.
function syncSession(sid, t, res) {
  const s = { id: sid };
  {
    const rooms = all('SELECT showroom_id FROM count_session_showrooms WHERE session_id=?', s.id).map(r => r.showroom_id);
    if (!rooms.length) return res;
    const want = all(`SELECT * FROM vehicles WHERE in_erp=1 AND showroom_id IN (${rooms.map(() => '?').join(',')})`, ...rooms);
    const cars = new Map(want.filter(v => !isBike(v.car_type)).map(v => [v.id, v]));
    const items = all('SELECT id, vehicle_id, found FROM count_items WHERE session_id=?', s.id);
    const have = new Set(items.map(i => i.vehicle_id));
    for (const it of items) {
      const v = cars.get(it.vehicle_id);
      if (v) run('UPDATE count_items SET expected_showroom_id=?, expected_erp_status=?, updated_at=? WHERE id=? AND (expected_showroom_id IS NOT ? OR expected_erp_status IS NOT ?)', v.showroom_id, v.erp_status, t, it.id, v.showroom_id, v.erp_status);
      else if (!it.found) { run('DELETE FROM count_items WHERE id=?', it.id); res.removed++; }
    }
    for (const v of cars.values()) if (!have.has(v.id)) {
      run('INSERT INTO count_items(session_id,vehicle_id,expected_showroom_id,expected_erp_status,updated_at) VALUES(?,?,?,?,?)', s.id, v.id, v.showroom_id, v.erp_status, t);
      res.added++;
    }
    const bikes = new Map();
    for (const v of want) if (isBike(v.car_type)) { const k = v.model || '(no model)'; const b = bikes.get(k) || { maker: v.maker, n: 0 }; b.n++; bikes.set(k, b); }
    for (const q of all('SELECT model, counted FROM count_qty WHERE session_id=?', s.id)) {
      if (bikes.has(q.model)) continue;
      if (q.counted) run('UPDATE count_qty SET expected=0, updated_at=? WHERE session_id=? AND model=?', t, s.id, q.model);
      else run('DELETE FROM count_qty WHERE session_id=? AND model=?', s.id, q.model);
    }
    for (const [m, b] of bikes) {
      if (one('SELECT 1 AS x FROM count_qty WHERE session_id=? AND model=?', s.id, m)) run('UPDATE count_qty SET expected=?, updated_at=? WHERE session_id=? AND model=? AND expected<>?', b.n, t, s.id, m, b.n);
      else run('INSERT INTO count_qty(session_id,model,maker,expected,updated_at) VALUES(?,?,?,?,?)', s.id, m, b.maker, b.n, t);
    }
  }
  return res;
}
const countName = codes => codes.length > 3 ? codes.slice(0, 3).join(', ') + ` +${codes.length - 3}` : codes.join(', ');
// Adds showrooms to an open count: their cars join the same list, ticks so far are kept.
function addShowrooms(user, sid, body, ip) {
  const ids = [...new Set((body.showroom_ids || []).map(Number).filter(Boolean))];
  if (!ids.length) fail(400, 'Pick at least one showroom');
  return tx(() => {
    const s = sessionRow(sid);
    if (s.status !== 'open') fail(409, 'This count is closed');
    if (!currentImport()) fail(400, 'Upload the ERP list first');
    const busy = one(`SELECT s.id, s.name FROM count_sessions s JOIN count_session_showrooms r ON r.session_id = s.id
      WHERE s.status = 'open' AND s.id <> ? AND r.showroom_id IN (${ids.map(() => '?').join(',')}) LIMIT 1`, sid, ...ids);
    if (busy) { const e = new HttpError(409, 'busy'); e.extra = { session_id: busy.id, session_name: busy.name }; throw e; }
    const t = now(), before = liveTotals(sid);
    const fresh = ids.filter(i => !s.showroom_ids.includes(i));
    for (const i of fresh) {
      if (!one('SELECT 1 AS x FROM showrooms WHERE id=?', i)) fail(400, 'Unknown showroom');
      run('INSERT INTO count_session_showrooms(session_id,showroom_id) VALUES(?,?)', sid, i);
    }
    syncSession(sid, t, { added: 0, removed: 0 });
    const codes = [...s.showroom_ids, ...fresh].map(i => one('SELECT code FROM showrooms WHERE id=?', i).code).sort();
    const name = countName(codes);
    run('UPDATE count_sessions SET name=? WHERE id=?', name, sid);
    const added = liveTotals(sid).total - before.total;
    audit(user, 'session.add_showrooms', 'count_session', sid, { name: s.name }, { name, added }, ip);
    return { id: sid, name, added };
  });
}
function liveTotals(sid) {
  const a = one('SELECT COUNT(*) AS total, COALESCE(SUM(found),0) AS found, COALESCE(SUM(is_wrong_park),0) AS wrong FROM count_items WHERE session_id=?', sid);
  const q = one('SELECT COALESCE(SUM(expected),0) AS e, COALESCE(SUM(MIN(counted,expected)),0) AS c FROM count_qty WHERE session_id=?', sid);
  const total = a.total + q.e, found = a.found + q.c;
  return { total, found, missing: total - found, wrong: a.wrong };
}
const ITEM_SQL = `SELECT ci.id, ci.vehicle_id, ci.expected_showroom_id, ci.expected_erp_status, ci.found, ci.actual_showroom_id, ci.is_wrong_park,
  ci.checked_by, u.display_name AS checked_by_name, ci.checked_at, ci.note, ci.row_version, ci.updated_at,
  v.frame_no, v.frame_last4, v.engine_no, v.maker, v.car_type, v.model, v.color, v.gear, v.booking_no
  FROM count_items ci JOIN vehicles v ON v.id = ci.vehicle_id LEFT JOIN users u ON u.id = ci.checked_by`;
const QTY_SQL = `SELECT q.model, q.maker, q.expected, q.counted, q.counted_at, u.display_name AS counted_by_name, q.updated_at
  FROM count_qty q LEFT JOIN users u ON u.id = q.counted_by`;
function sessionRow(sid) {
  const s = one(`SELECT s.*, a.display_name AS started_by_name, b.display_name AS closed_by_name FROM count_sessions s
    JOIN users a ON a.id = s.started_by LEFT JOIN users b ON b.id = s.closed_by WHERE s.id = ?`, sid);
  if (!s) fail(404, 'Count not found');
  s.showroom_ids = all('SELECT showroom_id FROM count_session_showrooms WHERE session_id=?', sid).map(r => r.showroom_id);
  return s;
}
function createSession(user, body, ip) {
  const ids = [...new Set((body.showroom_ids || []).map(Number).filter(Boolean))];
  if (!ids.length) fail(400, 'Pick at least one showroom');
  const imp = currentImport();
  if (!imp) fail(400, 'Upload the ERP list first');
  // one open count per showroom: a second one would split the ticks between two lists
  const busy = one(`SELECT s.id, s.name FROM count_sessions s JOIN count_session_showrooms r ON r.session_id = s.id
    WHERE s.status = 'open' AND r.showroom_id IN (${ids.map(() => '?').join(',')}) LIMIT 1`, ...ids);
  if (busy) { const e = new HttpError(409, 'busy'); e.extra = { session_id: busy.id, session_name: busy.name }; throw e; }
  return tx(() => {
    const t = now();
    const codes = ids.map(i => (one('SELECT code FROM showrooms WHERE id=?', i) || fail(400, 'Unknown showroom')).code).sort();
    const name = String(body.name || '').trim().slice(0, 150) || (codes.length > 3 ? codes.slice(0, 3).join(', ') + ` +${codes.length - 3}` : codes.join(', '));
    const sid = Number(run('INSERT INTO count_sessions(name,erp_import_id,erp_date,started_by,started_at) VALUES(?,?,?,?,?)', name, imp.id, imp.erp_date, user.id, t).lastInsertRowid);
    const vs = all(`SELECT * FROM vehicles WHERE in_erp=1 AND showroom_id IN (${ids.map(() => '?').join(',')})`, ...ids);
    const insS = db.prepare('INSERT INTO count_session_showrooms(session_id,showroom_id) VALUES(?,?)');
    ids.forEach(i => insS.run(sid, i));
    const insI = db.prepare('INSERT INTO count_items(session_id,vehicle_id,expected_showroom_id,expected_erp_status,updated_at) VALUES(?,?,?,?,?)');
    const bikes = new Map();
    for (const v of vs) {
      if (isBike(v.car_type)) { const k = v.model || '(no model)'; const b = bikes.get(k) || { maker: v.maker, n: 0 }; b.n++; bikes.set(k, b); }
      else insI.run(sid, v.id, v.showroom_id, v.erp_status, t);
    }
    const insQ = db.prepare('INSERT INTO count_qty(session_id,model,maker,expected,updated_at) VALUES(?,?,?,?,?)');
    for (const [m, b] of bikes) insQ.run(sid, m, b.maker, b.n, t);
    const tot = liveTotals(sid);
    run('UPDATE count_sessions SET total_cars=?, missing_count=? WHERE id=?', tot.total, tot.total, sid);
    audit(user, 'session.start', 'count_session', sid, null, { name, showrooms: codes, cars: tot.total }, ip);
    return { id: sid };
  });
}
function applyEvents(user, sid, events) {
  const s = sessionRow(sid);
  if (s.status === 'closed') fail(409, 'This count is closed');
  if (!Array.isArray(events) || events.length > 500) fail(400, 'Bad events');
  const results = [];
  tx(() => {
    for (const e of events) {
      const op = String(e.client_op_id || '');
      if (!/^[A-Za-z0-9-]{8,40}$/.test(op)) continue;
      const dt = String(e.device_time || now()).slice(0, 23), t = now();
      if (e.action === 'set_qty') {
        const q = one('SELECT * FROM count_qty WHERE session_id=? AND model=?', sid, String(e.model || ''));
        if (!q) continue;
        const ins = run('INSERT OR IGNORE INTO count_events(client_op_id,session_id,item_id,user_id,action,showroom_id,note,device_time,received_at) VALUES(?,?,?,?,?,?,?,?,?)',
          op, sid, null, user.id, 'set_qty', null, `${q.model}=${e.counted}`, dt, t);
        if (!ins.changes) continue;
        const n = Math.max(0, Math.min(9999, Math.round(Number(e.counted) || 0)));
        if (!q.counted_at || dt >= q.counted_at) run('UPDATE count_qty SET counted=?, counted_by=?, counted_at=?, updated_at=? WHERE session_id=? AND model=?', n, user.id, dt, t, sid, q.model);
        continue;
      }
      if (!['mark_found', 'mark_not_found', 'set_showroom', 'set_note'].includes(e.action)) continue;
      const it = one('SELECT * FROM count_items WHERE id=? AND session_id=?', Number(e.item_id), sid);
      if (!it) continue;
      const shId = e.showroom_id != null ? Number(e.showroom_id) : null;
      if (shId && !one('SELECT 1 AS x FROM showrooms WHERE id=?', shId)) continue;
      const note = e.action === 'set_note' ? String(e.note || '').slice(0, 500) : null;
      const ins = run('INSERT OR IGNORE INTO count_events(client_op_id,session_id,item_id,user_id,action,showroom_id,note,device_time,received_at) VALUES(?,?,?,?,?,?,?,?,?)',
        op, sid, it.id, user.id, e.action, shId, note, dt, t);
      if (!ins.changes) continue; // already received: retries are safe
      if (e.action === 'set_note') {
        run('UPDATE count_items SET note=?, row_version=row_version+1, updated_at=? WHERE id=?', note || null, t, it.id);
      } else if (!it.checked_at || dt >= it.checked_at) { // an older tap synced late never undoes a newer one
        if (e.action === 'mark_not_found') run('UPDATE count_items SET found=0, actual_showroom_id=NULL, checked_by=?, checked_at=?, row_version=row_version+1, updated_at=? WHERE id=?', user.id, dt, t, it.id);
        else run('UPDATE count_items SET found=1, actual_showroom_id=?, checked_by=?, checked_at=?, row_version=row_version+1, updated_at=? WHERE id=?', shId || it.expected_showroom_id, user.id, dt, t, it.id);
      }
      results.push(it.id);
    }
  });
  return results;
}
// Two open counts become one: showrooms, cars, ticks, motorbike counts and history move to "into".
// The old count id is remembered, so taps still queued on a phone for it land in the merged count.
function resolveMerged(sid) {
  for (let i = 0; i < 20; i++) { const m = one('SELECT into_session_id FROM count_merges WHERE from_session_id=?', sid); if (!m) break; sid = m.into_session_id; }
  return sid;
}
function mergeSessions(user, into, from, ip) {
  return tx(() => {
    const a = sessionRow(into), b = sessionRow(from);
    if (a.id === b.id) fail(400, 'Same count');
    if (a.status !== 'open' || b.status !== 'open') fail(409, 'Only open counts can be merged');
    const t = now(), before = liveTotals(into).total;
    for (const r of b.showroom_ids) run('INSERT OR IGNORE INTO count_session_showrooms(session_id,showroom_id) VALUES(?,?)', into, r);
    run('UPDATE count_items SET session_id=?, updated_at=? WHERE session_id=?', into, t, from);
    run('UPDATE count_events SET session_id=? WHERE session_id=?', into, from);
    for (const q of all('SELECT * FROM count_qty WHERE session_id=?', from)) {
      const x = one('SELECT * FROM count_qty WHERE session_id=? AND model=?', into, q.model);
      if (x) {
        const late = [x, q].filter(z => z.counted_at).sort((m, n) => (m.counted_at > n.counted_at ? 1 : -1)).pop();
        run('UPDATE count_qty SET expected=?, counted=?, counted_by=?, counted_at=?, updated_at=? WHERE session_id=? AND model=?',
          x.expected + q.expected, x.counted + q.counted, late ? late.counted_by : null, late ? late.counted_at : null, t, into, q.model);
      } else run('INSERT INTO count_qty(session_id,model,maker,expected,counted,counted_by,counted_at,updated_at) VALUES(?,?,?,?,?,?,?,?)',
        into, q.model, q.maker, q.expected, q.counted, q.counted_by, q.counted_at, t);
    }
    run('DELETE FROM count_qty WHERE session_id=?', from);
    run('UPDATE report_exports SET session_id=? WHERE session_id=?', into, from);
    run('DELETE FROM count_session_showrooms WHERE session_id=?', from);
    run('DELETE FROM count_sessions WHERE id=?', from);
    run('INSERT OR REPLACE INTO count_merges(from_session_id,into_session_id,merged_at) VALUES(?,?,?)', from, into, t);
    const codes = all('SELECT s.code FROM count_session_showrooms r JOIN showrooms s ON s.id=r.showroom_id WHERE r.session_id=?', into).map(r => r.code).sort();
    const name = countName(codes);
    run('UPDATE count_sessions SET name=? WHERE id=?', name, into);
    audit(user, 'session.merge', 'count_session', into, { into: a.name, from: b.name }, { name }, ip);
    return { id: into, name, added: liveTotals(into).total - before, from_name: b.name };
  });
}
// Removes an open count started by mistake, with all its ticks. Closed counts are never deleted.
function deleteSession(user, sid, ip) {
  return tx(() => {
    const s = sessionRow(sid);
    if (s.status !== 'open') fail(409, 'Only an open count can be deleted');
    const tot = liveTotals(sid);
    run('DELETE FROM report_exports WHERE session_id=?', sid);
    run('DELETE FROM showroom_corrections WHERE session_id=?', sid);
    run('DELETE FROM count_events WHERE session_id=?', sid);
    run('DELETE FROM count_items WHERE session_id=?', sid);
    run('DELETE FROM count_qty WHERE session_id=?', sid);
    run('DELETE FROM count_session_showrooms WHERE session_id=?', sid);
    run('DELETE FROM count_sessions WHERE id=?', sid);
    audit(user, 'session.delete', 'count_session', sid, { name: s.name, started_at: s.started_at, ...tot }, null, ip);
    return { ok: true };
  });
}
function closeSession(user, sid, ip) {
  return tx(() => {
    const s = sessionRow(sid);
    if (s.status === 'closed') fail(409, 'Already closed');
    const t = now(), tot = liveTotals(sid);
    run(`UPDATE count_sessions SET status='closed', closed_by=?, closed_at=?, total_cars=?, found_count=?, missing_count=?, wrong_park_count=? WHERE id=?`,
      user.id, t, tot.total, tot.found, tot.missing, tot.wrong, sid);
    const wrong = all('SELECT vehicle_id, expected_showroom_id, actual_showroom_id FROM count_items WHERE session_id=? AND is_wrong_park=1', sid);
    const ins = db.prepare(`INSERT OR IGNORE INTO showroom_corrections(session_id,vehicle_id,from_showroom_id,to_showroom_id,created_by,created_at) VALUES(?,?,?,?,?,?)`);
    for (const w of wrong) ins.run(sid, w.vehicle_id, w.expected_showroom_id, w.actual_showroom_id, user.id, t);
    audit(user, 'session.close', 'count_session', sid, { status: 'open' }, { status: 'closed', ...tot }, ip);
    return tot;
  });
}

/* ---------- http ---------- */
function send(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function readJson(req, limit) {
  return new Promise((ok, bad) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { bad(new HttpError(413, 'Too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { if (!chunks.length) return ok({}); try { ok(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { bad(new HttpError(400, 'Bad JSON')); } });
    req.on('error', bad);
  });
}
const need = (u, ...roles) => { if (!u) fail(401, 'Please log in'); if (roles.length && !roles.includes(u.role)) fail(403, 'Your role cannot do this'); return u; };

async function api(req, res, url) {
  const p = url.pathname.replace(/^.*\/api\//, '').split('/').filter(Boolean);
  const M = req.method, ip = req.socket.remoteAddress;
  const body = M === 'POST' || M === 'PUT' ? await readJson(req, 20 * 1024 * 1024) : {};
  const u = authUser(req);
  if (u) run('UPDATE auth_tokens SET last_seen_at=? WHERE token=?', now(), u.token);
  const R = p.join('/');

  if (R === 'status' && M === 'GET') {
    return send(res, 200, { has_users: !!one('SELECT 1 AS x FROM users LIMIT 1'), me: publicUser(u), time: now() });
  }
  if (R === 'setup' && M === 'POST') {
    if (one('SELECT 1 AS x FROM users LIMIT 1')) fail(403, 'Setup is already done');
    const username = cleanUsername(body.username); checkPwStrength(body.password);
    const name = String(body.display_name || '').trim().slice(0, 100) || username;
    const t = now();
    const id = Number(run('INSERT INTO users(username,display_name,password_hash,role,language,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',
      username, name, hashPw(body.password), 'admin', body.language === 'en' ? 'en' : 'lo', t, t).lastInsertRowid);
    audit({ id }, 'user.setup', 'user', id, null, { username, role: 'admin' }, ip);
    return send(res, 200, { token: newToken(id), me: publicUser(one('SELECT * FROM users WHERE id=?', id)) });
  }
  if (R === 'login' && M === 'POST') {
    const name = String(body.username || '').trim().toLowerCase(), f = fails.get(name);
    if (f && f.until > Date.now()) fail(429, 'Too many tries. Wait 30 seconds.');
    const x = one('SELECT * FROM users WHERE username=?', name);
    if (!x || !x.is_active || !checkPw(body.password || '', x.password_hash)) {
      const n = (f ? f.n : 0) + 1; fails.set(name, { n, until: n >= 5 ? Date.now() + 30000 : 0 });
      fail(401, 'Wrong username or password');
    }
    fails.delete(name);
    run('UPDATE users SET last_login_at=? WHERE id=?', now(), x.id);
    return send(res, 200, { token: newToken(x.id), me: publicUser(x) });
  }
  if (R === 'logout' && M === 'POST') { if (u) run('DELETE FROM auth_tokens WHERE token=?', u.token); return send(res, 200, { ok: true }); }

  need(u);
  if (R === 'me' && M === 'PUT') {
    if (body.language === 'en' || body.language === 'lo') run('UPDATE users SET language=?, updated_at=? WHERE id=?', body.language, now(), u.id);
    if (body.password) {
      if (!checkPw(body.old_password || '', u.password_hash)) fail(400, 'Current password is wrong');
      checkPwStrength(body.password);
      run('UPDATE users SET password_hash=?, updated_at=? WHERE id=?', hashPw(body.password), now(), u.id);
    }
    return send(res, 200, { me: publicUser(one('SELECT * FROM users WHERE id=?', u.id)) });
  }

  // users (admin)
  if (p[0] === 'users') {
    need(u, 'admin');
    if (p.length === 1 && M === 'GET') return send(res, 200, { users: all('SELECT * FROM users ORDER BY is_active DESC, display_name').map(x => ({ ...publicUser(x), last_login_at: x.last_login_at })) });
    if (p.length === 1 && M === 'POST') {
      const username = cleanUsername(body.username); checkPwStrength(body.password);
      if (one('SELECT 1 AS x FROM users WHERE username=?', username)) fail(400, 'That username is taken');
      const role = ['admin', 'checker', 'manager'].includes(body.role) ? body.role : 'checker', t = now();
      const id = Number(run('INSERT INTO users(username,display_name,password_hash,role,language,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',
        username, String(body.display_name || username).trim().slice(0, 100), hashPw(body.password), role, body.language === 'en' ? 'en' : 'lo', t, t).lastInsertRowid);
      audit(u, 'user.create', 'user', id, null, { username, role }, ip);
      return send(res, 200, { id });
    }
    if (p.length === 2 && M === 'PUT') {
      const x = one('SELECT * FROM users WHERE id=?', Number(p[1])) || fail(404, 'User not found');
      const role = ['admin', 'checker', 'manager'].includes(body.role) ? body.role : x.role;
      const active = body.is_active === undefined ? x.is_active : (body.is_active ? 1 : 0);
      if (x.id === u.id && (role !== 'admin' || !active)) fail(400, 'You cannot remove your own admin access');
      const name = String(body.display_name || x.display_name).trim().slice(0, 100);
      run('UPDATE users SET display_name=?, role=?, is_active=?, updated_at=? WHERE id=?', name, role, active, now(), x.id);
      if (body.password) { checkPwStrength(body.password); run('UPDATE users SET password_hash=? WHERE id=?', hashPw(body.password), x.id); run('DELETE FROM auth_tokens WHERE user_id=? AND token<>?', x.id, u.token); }
      if (!active) run('DELETE FROM auth_tokens WHERE user_id=?', x.id);
      audit(u, 'user.update', 'user', x.id, publicUser(x), { display_name: name, role, is_active: !!active, password_reset: !!body.password }, ip);
      return send(res, 200, { ok: true });
    }
  }

  if (R === 'home' && M === 'GET') {
    const imp = currentImport();
    const showrooms = all(`SELECT s.id, s.code, s.is_in_transit, COUNT(v.id) AS cars FROM showrooms s
      LEFT JOIN vehicles v ON v.showroom_id = s.id AND v.in_erp = 1 WHERE s.is_active=1 GROUP BY s.id ORDER BY s.sort_order, cars DESC, s.code`);
    const sessions = all(`SELECT s.id, s.name, s.status, s.erp_date, s.started_at, s.closed_at, s.total_cars, s.found_count, s.missing_count, s.wrong_park_count,
      u.display_name AS started_by_name FROM count_sessions s JOIN users u ON u.id=s.started_by ORDER BY s.status='closed', COALESCE(s.closed_at, s.started_at) DESC LIMIT 40`);
    for (const s of sessions) if (s.status === 'open') s.showroom_ids = all('SELECT showroom_id FROM count_session_showrooms WHERE session_id=?', s.id).map(r => r.showroom_id);
    for (const s of sessions) if (s.status === 'open') { const tt = liveTotals(s.id); Object.assign(s, { total_cars: tt.total, found_count: tt.found, missing_count: tt.missing, wrong_park_count: tt.wrong }); }
    return send(res, 200, { import: imp || null, showrooms, sessions });
  }
  if (R === 'showrooms' && M === 'GET') return send(res, 200, { showrooms: all('SELECT id, code, is_in_transit, is_active FROM showrooms ORDER BY sort_order, code') });

  if (p[0] === 'import' && M === 'POST') {
    need(u, 'admin');
    if (p[1] === 'preview') {
      const rows = cleanRows(body.rows);
      const open = all("SELECT DISTINCT s.code FROM count_session_showrooms r JOIN showrooms s ON s.id=r.showroom_id JOIN count_sessions c ON c.id=r.session_id WHERE c.status='open'").map(r => r.code);
      return send(res, 200, { ...previewOf(diffImport(rows), String(body.file_sha256 || '')), rooms: roomsOf(rows, open) });
    }
    if (p.length === 1) return send(res, 200, doImport(u, body, ip));
    if (p[2] === 'delete') return send(res, 200, deleteImport(u, Number(p[1]), ip));
  }

  if (p[0] === 'sessions') {
    if (p.length === 1 && M === 'POST') { need(u, 'admin', 'checker'); return send(res, 200, createSession(u, body, ip)); }
    let sid = Number(p[1]);
    const into = resolveMerged(sid);
    if (into !== sid) {
      if (p[2] === 'events' && M === 'POST') sid = into; // queued taps of a merged count go to the merged one
      else { const e = new HttpError(404, 'This count was merged into another'); e.extra = { merged_into: into }; throw e; }
    }
    if (p[2] === 'merge' && M === 'POST') { need(u, 'admin', 'checker'); return send(res, 200, mergeSessions(u, sid, resolveMerged(Number(body.from_session_id)), ip)); }
    if (p.length === 2 && M === 'GET') {
      const s = sessionRow(sid);
      return send(res, 200, { session: s, items: all(ITEM_SQL + ' WHERE ci.session_id=?', sid), qty: all(QTY_SQL + ' WHERE q.session_id=? ORDER BY q.expected DESC', sid), server_time: now() });
    }
    if (p[2] === 'changes' && M === 'GET') {
      const since = String(url.searchParams.get('since') || '');
      const t = now();
      return send(res, 200, { session: sessionRow(sid), items: all(ITEM_SQL + ' WHERE ci.session_id=? AND ci.updated_at>=?', sid, since),
        qty: all(QTY_SQL + ' WHERE q.session_id=? AND q.updated_at>=?', sid, since), server_time: t });
    }
    if (p[2] === 'events' && M === 'POST') {
      need(u, 'admin', 'checker');
      const ids = applyEvents(u, sid, body.events);
      return send(res, 200, { ok: true, items: ids.length ? all(ITEM_SQL + ` WHERE ci.id IN (${ids.map(() => '?').join(',')})`, ...ids) : [] });
    }
    if (p[2] === 'close' && M === 'POST') { need(u, 'admin'); return send(res, 200, closeSession(u, sid, ip)); }
    if (p[2] === 'showrooms' && M === 'POST') { need(u, 'admin', 'checker'); return send(res, 200, addShowrooms(u, sid, body, ip)); }
    if (p[2] === 'delete' && M === 'POST') { need(u, 'admin'); return send(res, 200, deleteSession(u, sid, ip)); }
    if (p[2] === 'corrections' && M === 'GET') {
      need(u, 'admin');
      return send(res, 200, { corrections: all(`SELECT c.id, c.status, c.exported_at, v.frame_no, v.model, v.color, a.code AS from_code, b.code AS to_code,
        ci.checked_at, ci.note, uu.display_name AS checked_by_name FROM showroom_corrections c JOIN vehicles v ON v.id=c.vehicle_id
        LEFT JOIN showrooms a ON a.id=c.from_showroom_id JOIN showrooms b ON b.id=c.to_showroom_id
        LEFT JOIN count_items ci ON ci.session_id=c.session_id AND ci.vehicle_id=c.vehicle_id LEFT JOIN users uu ON uu.id=ci.checked_by
        WHERE c.session_id=? ORDER BY v.frame_last4`, sid) });
    }
    if (p[2] === 'exports' && M === 'POST') {
      need(u);
      const kind = ['excel', 'pdf', 'corrections'].includes(body.kind) ? body.kind : fail(400, 'Bad kind');
      if (kind === 'corrections') { need(u, 'admin'); run(`UPDATE showroom_corrections SET exported_at=? WHERE session_id=? AND status='pending_erp'`, now(), sid); }
      run('INSERT INTO report_exports(session_id,kind,file_name,created_by,created_at) VALUES(?,?,?,?,?)', sid, kind, String(body.file_name || '').slice(0, 255), u.id, now());
      return send(res, 200, { ok: true });
    }
  }
  fail(404, 'Not found');
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };
function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.normalize(path.join(PUB, rel));
  if (!file.startsWith(PUB)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('Not found'); }
    const ext = path.extname(file);
    const fresh = ext === '.html' || file.endsWith('sw.js') || ext === '.webmanifest';
    res.writeHead(200, { 'content-type': TYPES[ext] || 'application/octet-stream', 'cache-control': fresh ? 'no-cache' : 'public, max-age=86400' });
    res.end(data);
  });
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.includes('/api/')) return await api(req, res, url);
    serveStatic(req, res, url);
  } catch (e) {
    if (e instanceof HttpError) return send(res, e.code, { error: e.message, ...(e.extra || {}) });
    console.error(e);
    send(res, 500, { error: 'Server error' });
  }
}).listen(PORT, () => {
  const nets = require('node:os').networkInterfaces();
  const ips = Object.values(nets).flat().filter(n => n && n.family === 'IPv4' && !n.internal).map(n => n.address);
  console.log(`Yard Stock Count running:\n  http://localhost:${PORT}\n` + ips.map(ip => `  http://${ip}:${PORT}   (phones on the same Wi-Fi)`).join('\n'));
  if (!one('SELECT 1 AS x FROM users LIMIT 1')) console.log('First run: open the address and create the admin account.');
});
