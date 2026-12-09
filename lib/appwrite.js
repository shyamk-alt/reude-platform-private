// lib/appwrite.js - REUDE connection to Appwrite (Client, Databases, Storage).
//
// This site has no build step, so instead of the npm "appwrite" package this file talks to the
// Appwrite REST API directly with fetch. The classes below have the same names and the same
// method shapes as the official Web SDK (Client, Databases, Storage, Query, ID), so the app
// can be moved to the npm package later by changing only this file.
//
// Settings come from /api/config (served from Vercel environment variables):
//   VITE_APPWRITE_ENDPOINT    = https://cloud.appwrite.io/v1
//   VITE_APPWRITE_PROJECT_ID  = <your Appwrite project id>
//   VITE_APPWRITE_DATABASE_ID = reude_db
//   VITE_APPWRITE_BUCKET_ID   = team_files

export const COLLECTIONS = { orders: 'orders', tasks: 'tasks', inventory: 'inventory', payments: 'payments' };
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const ALLOWED_TYPES = ['jpg', 'jpeg', 'png', 'pdf', 'doc', 'docx', 'xlsx', 'csv'];
const CHUNK = 5 * 1024 * 1024;
const KEY_BACKUP = 'reude-files-backup', KEY_META = 'reude-files-meta';

const ls = {
  get(k, d) { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage full or blocked */ } },
};

export class AppwriteException extends Error {
  constructor(message, code = 0, type = '') { super(message); this.name = 'AppwriteException'; this.code = code; this.type = type; }
}

export const ID = { unique: () => 'unique()' };
export const Query = {
  limit: (n) => JSON.stringify({ method: 'limit', values: [n] }),
  orderAsc: (a) => JSON.stringify({ method: 'orderAsc', attribute: a }),
  orderDesc: (a) => JSON.stringify({ method: 'orderDesc', attribute: a }),
  equal: (a, v) => JSON.stringify({ method: 'equal', attribute: a, values: Array.isArray(v) ? v : [v] }),
};

export class Client {
  constructor() { this.endpoint = 'https://cloud.appwrite.io/v1'; this.project = ''; }
  setEndpoint(e) { this.endpoint = String(e || '').replace(/\/+$/, ''); return this; }
  setProject(p) { this.project = String(p || ''); return this; }
  url(path, params) {
    const u = new URL(this.endpoint + path);
    Object.entries(params || {}).forEach(([k, v]) => {
      if (Array.isArray(v)) v.forEach((x, i) => u.searchParams.append(k + '[' + i + ']', x));
      else if (v != null) u.searchParams.set(k, v);
    });
    return u.toString();
  }
  // JSON request. Network problems become "Cannot reach Appwrite." and never hang (10 s limit).
  async call(method, path, { params, body, timeout = 10000 } = {}) {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), timeout);
    let res;
    try {
      res = await fetch(this.url(path, params), {
        method, signal: ctl.signal, cache: 'no-store',
        headers: { 'X-Appwrite-Project': this.project, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (e) { throw new AppwriteException('Cannot reach Appwrite.', 0, 'network'); } finally { clearTimeout(timer); }
    let data = null; try { data = await res.json(); } catch (e) { /* empty body */ }
    if (!res.ok) throw new AppwriteException((data && data.message) || ('Appwrite error ' + res.status), res.status, (data && data.type) || '');
    return data;
  }
}

export class Databases {
  constructor(client) { this.client = client; }
  listDocuments(db, col, queries = []) { return this.client.call('GET', `/databases/${db}/collections/${col}/documents`, { params: { queries } }); }
  getDocument(db, col, id) { return this.client.call('GET', `/databases/${db}/collections/${col}/documents/${id}`); }
  createDocument(db, col, id, data, permissions) { return this.client.call('POST', `/databases/${db}/collections/${col}/documents`, { body: { documentId: id, data, ...(permissions ? { permissions } : {}) } }); }
  updateDocument(db, col, id, data) { return this.client.call('PATCH', `/databases/${db}/collections/${col}/documents/${id}`, { body: { data } }); }
  deleteDocument(db, col, id) { return this.client.call('DELETE', `/databases/${db}/collections/${col}/documents/${id}`); }
}

export class Storage {
  constructor(client) { this.client = client; }
  listFiles(bucket, queries = []) { return this.client.call('GET', `/storage/buckets/${bucket}/files`, { params: { queries } }); }
  deleteFile(bucket, id) { return this.client.call('DELETE', `/storage/buckets/${bucket}/files/${id}`); }
  getFileView(bucket, id) { return this.client.url(`/storage/buckets/${bucket}/files/${id}/view`, { project: this.client.project }); }
  getFileDownload(bucket, id) { return this.client.url(`/storage/buckets/${bucket}/files/${id}/download`, { project: this.client.project }); }
  // Browser upload with progress. Files over 5 MB are sent in 5 MB pieces (Appwrite's chunked upload).
  createFile(bucket, id, file, onProgress) {
    const total = file.size, c = this.client;
    const send = (start, fileId) => new Promise((resolve, reject) => {
      const end = Math.min(start + CHUNK, total), fd = new FormData();
      fd.append('fileId', fileId || id);
      fd.append('file', total > CHUNK ? file.slice(start, end) : file, file.name);
      const x = new XMLHttpRequest();
      x.open('POST', c.url(`/storage/buckets/${bucket}/files`));
      x.setRequestHeader('X-Appwrite-Project', c.project);
      if (total > CHUNK) { x.setRequestHeader('Content-Range', `bytes ${start}-${end - 1}/${total}`); if (fileId) x.setRequestHeader('X-Appwrite-ID', fileId); }
      x.upload.onprogress = (ev) => { if (ev.lengthComputable && onProgress) onProgress(Math.min(99, Math.round((start + ev.loaded) * 100 / total))); };
      x.timeout = 120000;
      x.onerror = x.ontimeout = () => reject(new AppwriteException('Cannot reach Appwrite.', 0, 'network'));
      x.onload = () => {
        let d = null; try { d = JSON.parse(x.responseText); } catch (e) { /* ignore */ }
        if (x.status >= 200 && x.status < 300) return resolve(d);
        reject(new AppwriteException((d && d.message) || ('Upload failed (' + x.status + ').'), x.status, (d && d.type) || ''));
      };
      x.send(fd);
    });
    return (async () => {
      let start = 0, fileId = null, last = null;
      do { last = await send(start, fileId); fileId = (last && last.$id) || fileId; start += CHUNK; } while (start < total);
      if (onProgress) onProgress(100);
      return last;
    })();
  }
}

// ---- shared client + configuration ----
export const client = new Client();
export const databases = new Databases(client);
export const storage = new Storage(client);

let cfgPromise = null, cfg = null;
// Reads /api/config once. Resolves to { configured, endpoint, projectId, databaseId, bucketId }.
export function config(force = false) {
  if (!cfgPromise || force) {
    cfgPromise = fetch('/api/config', { cache: 'no-store' }).then((r) => r.json()).then((c) => {
      cfg = c || {}; if (cfg.configured) client.setEndpoint(cfg.endpoint).setProject(cfg.projectId); return cfg;
    }).catch(() => { cfgPromise = null; return { configured: false, offline: true }; });
  }
  return cfgPromise;
}
export function reset() { cfgPromise = null; cfg = null; }

// Returns the loaded settings or throws the "Cannot reach Appwrite." error when the Project ID is missing.
export async function ready() {
  const c = await config();
  if (c && c.offline) throw new AppwriteException('Cannot reach the server. Check your internet connection and press Retry.', 0, 'network');
  if (!c || !c.configured) { const e = new AppwriteException('Cannot reach Appwrite. The Project ID is not set on this site yet.', 0, 'not_configured'); throw e; }
  return c;
}

// Turns any error into one short sentence for the screen.
export function friendly(err) {
  if (!err) return 'Something went wrong.';
  if (err.type === 'not_configured' || err.type === 'network' || err.type === 'demo') return err.message;
  if (err.code === 401 || err.code === 403) return 'Appwrite refused access. In the Appwrite console, give the Any role access on the collection or bucket.';
  if (err.code === 404) return 'Appwrite could not find the database, collection or bucket. Run appwrite/setup.mjs once.';
  return err.message || 'Something went wrong.';
}

// ---- Demo Mode ----
// Used when (a) the Project ID is not set on the site, or (b) the Project ID is set but Appwrite cannot be
// used right now (browser blocked by CORS because the Web platform is missing, access refused, bucket missing,
// server down). Files are then kept in this browser only (localStorage), so Team Storage still works for a demo
// and the screen never shows a red error. The browser allows about 5 MB in total and a file takes about 1.33x
// its size as text, so the limits are 2 MB per file and 3 MB in all. As soon as Appwrite works again, the real
// bucket is used for new uploads and the files kept in this browser stay in the list (nothing is lost).
const KEY_DEMO = 'reude-demo-files', KEY_DEMO_DATA = 'reude-demo-data-';
export const DEMO_MAX_FILE = 2 * 1024 * 1024, DEMO_MAX_TOTAL = 3 * 1024 * 1024;
const MIME = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', pdf: 'application/pdf', doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', csv: 'text/csv',
};
const mb = (n) => (n / 1048576).toFixed(n % 1048576 ? 1 : 0) + ' MB';
const demoError = (m) => new AppwriteException(m, 0, 'demo');

let fallbackWhy = '', nextProbe = 0; // why Appwrite is not usable right now (empty = fine); when to try it again
// True when the page should show the blue Demo Mode note.
export function isDemo() { return (!!cfg && cfg.configured === false) || !!fallbackWhy; }
// One short reason when the Project ID is set but Appwrite cannot be used (empty otherwise).
export function demoWhy() { return fallbackWhy; }
// "Try Appwrite again": forget the last failure and read the settings once more.
export function retry() { fallbackWhy = ''; nextProbe = 0; cfgPromise = null; }
async function demoMode() { const c = await config(); return !!c && c.configured === false && !c.offline; }
// True for "Appwrite is not usable" problems (no connection, access refused, not found, server error).
// Not for a file the bucket itself rejects (for example 400 or 413): that message goes to the user.
export function isFallbackError(e) {
  return !!e && (e.type === 'network' || e.type === 'not_configured' || !e.code || [401, 403, 404, 408, 429].includes(e.code) || e.code >= 500);
}
export function whyDown(e) {
  const host = (typeof location !== 'undefined' && location.hostname) || 'this site';
  if (e && (e.code === 401 || e.code === 403)) return 'Appwrite refused access. Give the Any role access on the bucket team_files.';
  if (e && e.code === 404) return 'Appwrite could not find the project or the bucket team_files.';
  if (e && e.code >= 500) return 'Appwrite is not answering right now.';
  return 'Appwrite is not reachable from this site yet. Add ' + host + ' as a Web platform in the Appwrite console.';
}
const downNow = (e) => { fallbackWhy = whyDown(e); nextProbe = Date.now() + 30000; };
const isDemoId = (id) => String(id).indexOf('demo_') === 0;

const demoRows = () => ls.get(KEY_DEMO, []);
function demoSave(key, text) { // like localStorage.setItem, but says so when the browser is full
  try { localStorage.setItem(key, text); } catch (e) { throw demoError('This browser has no space left for demo files. Delete a demo file first, or finish the Appwrite setup.'); }
}
function readDataUrl(file, onProgress) {
  return new Promise((ok, bad) => {
    const r = new FileReader();
    r.onprogress = (e) => { if (onProgress && e.lengthComputable) onProgress(Math.min(99, Math.round((e.loaded / e.total) * 100))); };
    r.onload = () => ok(String(r.result));
    r.onerror = () => bad(demoError('Could not read this file. Please try again.'));
    r.readAsDataURL(file);
  });
}
function dataUrlToBlob(url, type) {
  const bin = atob(url.slice(url.indexOf(',') + 1)), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
}
async function demoUpload(file, who, rel, onProgress) {
  if (file.size > DEMO_MAX_FILE) throw demoError('Demo Mode keeps files in this browser, so the limit is ' + mb(DEMO_MAX_FILE) + ' per file. The normal 10 MB limit works after Appwrite is set up.');
  const rows = demoRows(), used = rows.reduce((n, r) => n + (r.file_size || 0), 0);
  if (used + file.size > DEMO_MAX_TOTAL) throw demoError('Demo storage is full (' + mb(DEMO_MAX_TOTAL) + ' in this browser). Delete a demo file first, or finish the Appwrite setup.');
  const url = await readDataUrl(file, onProgress);
  const id = 'demo_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  demoSave(KEY_DEMO_DATA + id, url);
  const row = {
    id, file_name: file.name, file_path: id, file_type: file.type || MIME[ext(file.name)] || ext(file.name), file_size: file.size,
    created_at: new Date().toISOString(), uploaded_by_name: who || 'Team', shared: !(rel && rel.shared === false),
    related_type: (rel && rel.type) || 'general', related_id: (rel && rel.id) || null,
  };
  try { demoSave(KEY_DEMO, JSON.stringify([row, ...rows])); } catch (e) { try { localStorage.removeItem(KEY_DEMO_DATA + id); } catch (x) { /* nothing to undo */ } throw e; }
  if (onProgress) onProgress(100);
  return row;
}
function demoUrl(id) {
  const row = demoRows().find((r) => r.id === id);
  let url = null; try { url = localStorage.getItem(KEY_DEMO_DATA + id); } catch (e) { /* blocked */ }
  if (!row || !url) throw demoError('This demo file is no longer in this browser.');
  return URL.createObjectURL(dataUrlToBlob(url, row.file_type || MIME[ext(row.file_name)] || 'application/octet-stream'));
}
function demoDelete(id) {
  try { localStorage.removeItem(KEY_DEMO_DATA + id); } catch (e) { /* blocked */ }
  ls.set(KEY_DEMO, demoRows().filter((r) => r.id !== id));
}

// ---- Team Storage (bucket) ----
const ext = (n) => (String(n).split('.').pop() || '').toLowerCase();
const mapFile = (f, meta) => {
  const m = (meta && meta[f.$id]) || {};
  return {
    id: f.$id, file_name: f.name, file_path: f.$id, file_type: f.mimeType || ext(f.name), file_size: f.sizeOriginal,
    created_at: f.$createdAt, uploaded_by_name: m.by || 'Team', shared: m.shared !== false,
    related_type: m.rt || 'general', related_id: m.rid || null,
  };
};
const matches = (row, rel) => (!rel || !rel.relatedType || row.related_type === rel.relatedType) && (!rel || !rel.relatedId || String(row.related_id) === String(rel.relatedId));

// Local backup of the file list (names, sizes, dates - not the files themselves).
export function backupFiles(rel) { return ls.get(KEY_BACKUP, []).filter((r) => matches(r, rel)); }

// Lists every file in the bucket. Saves a local backup on success; throws on failure.
export async function listFiles(rel) {
  const mine = () => demoRows().filter((r) => matches(r, rel));
  if (await demoMode()) return mine();
  if (fallbackWhy && Date.now() < nextProbe) return mine(); // Appwrite failed a moment ago: do not wait again
  try {
    const c = await ready();
    const d = await storage.listFiles(c.bucketId, [Query.limit(500), Query.orderDesc('$createdAt')]);
    const meta = ls.get(KEY_META, {}), rows = (d.files || []).map((f) => mapFile(f, meta));
    ls.set(KEY_BACKUP, rows); fallbackWhy = '';
    return [...rows.filter((r) => matches(r, rel)), ...mine()].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  } catch (e) { downNow(e); return mine(); }
}

export async function uploadFile(file, who, rel, onProgress) {
  if ((await demoMode()) || (fallbackWhy && Date.now() < nextProbe)) return demoUpload(file, who, rel, onProgress);
  try {
    const c = await ready();
    const f = await storage.createFile(c.bucketId, ID.unique(), file, onProgress);
    const meta = ls.get(KEY_META, {});
    meta[f.$id] = { by: who, rt: (rel && rel.type) || 'general', rid: (rel && rel.id) || null, shared: !(rel && rel.shared === false) };
    ls.set(KEY_META, meta);
    const row = mapFile(f, meta), list = ls.get(KEY_BACKUP, []).filter((r) => r.id !== row.id);
    ls.set(KEY_BACKUP, [row, ...list]); fallbackWhy = '';
    return row;
  } catch (e) {
    if (!isFallbackError(e)) throw e; // the bucket itself refused this file (type or size): say so
    downNow(e); return demoUpload(file, who, rel, onProgress);
  }
}

export async function fileUrl(id, download) {
  if (isDemoId(id)) return demoUrl(id);
  const c = await ready();
  return download ? storage.getFileDownload(c.bucketId, id) : storage.getFileView(c.bucketId, id);
}

export async function deleteFile(id) {
  if (isDemoId(id)) return demoDelete(id);
  const c = await ready();
  await storage.deleteFile(c.bucketId, id);
  ls.set(KEY_BACKUP, ls.get(KEY_BACKUP, []).filter((r) => r.id !== id));
  const meta = ls.get(KEY_META, {}); delete meta[id]; ls.set(KEY_META, meta);
}
