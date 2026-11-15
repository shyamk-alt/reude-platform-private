'use strict';
// Shared server helpers: shared database (private Vercel Blob with ETag compare-and-swap), small utilities.
let _blob; const blob = () => (_blob ||= import('@vercel/blob'));
const STATE_PATH = 'state.json';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
class Conflict extends Error { constructor() { super('conflict'); this.code = 'CONFLICT'; } }
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

async function readState({ ifNoneMatch } = {}) {
  const { get } = await blob();
  const r = await get(STATE_PATH, { access: 'private', useCache: false, ...(ifNoneMatch ? { ifNoneMatch } : {}) });
  if (!r) return { etag: null, state: null };
  if (r.statusCode === 304) return { etag: r.blob.etag, state: null, unchanged: true };
  const text = await new Response(r.stream).text();
  return { etag: r.blob.etag, state: JSON.parse(text) };
}
async function writeState(state, ifMatchEtag) {
  const { put, BlobPreconditionFailedError } = await blob();
  try {
    const out = await put(STATE_PATH, JSON.stringify(state), {
      access: 'private', contentType: 'application/json', addRandomSuffix: false, cacheControlMaxAge: 60,
      allowOverwrite: !!ifMatchEtag, ...(ifMatchEtag ? { ifMatch: ifMatchEtag } : {}),
    });
    return out.etag;
  } catch (e) {
    if ((BlobPreconditionFailedError && e instanceof BlobPreconditionFailedError) || /already exists|precondition/i.test(String((e && e.message) || ''))) throw new Conflict();
    throw e;
  }
}
// Read-modify-write with retry; fn(state) mutates the state and returns a result.
async function mutate(fn, tries = 6) {
  for (let i = 0; i < tries; i++) {
    const cur = await readState();
    if (!cur.state) throw new HttpError(404, 'No data has been saved yet. Open the platform once first.');
    const out = await fn(cur.state);
    try { await writeState(cur.state, cur.etag); return out; }
    catch (e) { if (e instanceof Conflict && i < tries - 1) { await sleep(40 + i * 60); continue; } throw e; }
  }
  throw new HttpError(503, 'The system is busy, please try again.');
}
async function putBlob(pathname, body, contentType, { overwrite = false, suffix = true } = {}) {
  const { put } = await blob();
  return put(pathname, body, { access: 'private', contentType, addRandomSuffix: suffix, allowOverwrite: overwrite, cacheControlMaxAge: 60 });
}
async function getBlob(pathname, opts = {}) { const { get } = await blob(); return get(pathname, { access: 'private', ...opts }); }

// ---- request helpers
function send(res, status, obj, headers = {}) {
  res.statusCode = status; res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.setHeader('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(JSON.stringify(obj));
}
function body(req) { let b = req.body; if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = {}; } } return b && typeof b === 'object' ? b : {}; }
function sameOrigin(req) { const o = req.headers.origin; if (!o) return true; try { return new URL(o).host === req.headers.host; } catch (e) { return false; } }
const ip = (req) => String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'x').split(',')[0].trim();
const hits = new Map();
function limited(key, max, ms) {
  const now = Date.now(); const a = (hits.get(key) || []).filter((t) => now - t < ms);
  if (a.length >= max) { hits.set(key, a); return true; }
  a.push(now); hits.set(key, a); if (hits.size > 5000) hits.clear(); return false;
}
const clip = (s, n) => String(s == null ? '' : s).slice(0, n);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9-]{2,39}$/;
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const pad = (n, w = 4) => String(n).padStart(w, '0');
function pushNote(state, { title, body: b = '', sev = 'info', link = '', to = ['role:Admin', 'role:Management', 'role:Engineer'], key = null }) {
  state.notifications ||= []; state.counters ||= {};
  if (key && state.notifications.some((n) => n.key === key)) return;
  state.counters.notif = (state.counters.notif || 0) + 1;
  state.notifications.unshift({ id: 'N-' + pad(state.counters.notif), ts: new Date().toISOString(), rule: null, sev, to, title, body: b, link, key, readBy: [] });
  if (state.notifications.length > 600) state.notifications.length = 600;
}
// Only people logged in to Supabase may read or write the shared workspace. The browser sends its Supabase access token; we ask Supabase who it is (cached for a minute).
const tokCache = new Map();
async function requireUser(req) {
  const m = /^Bearer\s+(\S+)$/i.exec(String((req.headers && req.headers.authorization) || '')); if (!m) throw new HttpError(401, 'Please log in.');
  const t = m[1], hit = tokCache.get(t); if (hit && hit.exp > Date.now()) return hit.user;
  const url = String(process.env.SUPABASE_URL || '').replace(/\/+$/, ''), key = String(process.env.SUPABASE_PUBLISHABLE_KEY || '');
  if (!url || !key) throw new HttpError(503, 'Login is not set up on the server.');
  let r; try { r = await fetch(url + '/auth/v1/user', { headers: { apikey: key, authorization: 'Bearer ' + t } }); } catch (e) { throw new HttpError(503, 'Could not check your login right now.'); }
  if (!r.ok) throw new HttpError(401, 'Please log in again.');
  const user = await r.json(); if (!user || !user.id) throw new HttpError(401, 'Please log in again.');
  if (tokCache.size > 200) tokCache.clear(); tokCache.set(t, { user, exp: Date.now() + 60000 }); return user;
}

module.exports = { requireUser, readState, writeState, mutate, putBlob, getBlob, send, body, sameOrigin, ip, limited, clip, ID_RE, norm, pad, pushNote, Conflict, HttpError, sleep };
