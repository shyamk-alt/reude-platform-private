// lib/claims.js - reimbursement claims. Source of truth: the Appwrite "claims" collection, so a claim an
// employee files on one phone is seen by Finance on another. If Appwrite cannot be reached (or the Project ID
// is not set) the claims are kept in this browser so the screen still works. Status flow: Pending -> Approved -> Paid.
import * as aw from '/lib/appwrite.js';

export const STATUSES = ['Pending', 'Approved', 'Paid'];
const COL = 'claims', KEY_LOCAL = 'reude-claims-local', KEY_CACHE = 'reude-claims-cache';
const ls = {
  get(k, d) { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* blocked */ } },
};
const state = { claims: [], mode: 'loading', why: '' }; // mode: loading | appwrite | local
let sig = '', toast = null, timer = null, busy = null, lastAt = 0, bc = null;
const subs = new Set();
try { bc = new BroadcastChannel('reude-claims'); bc.onmessage = () => refresh(true); } catch (e) { /* not supported */ }
const bcPost = () => { try { bc && bc.postMessage(1); } catch (e) { /* ignore */ } };
const notify = () => subs.forEach((f) => { try { f(); } catch (e) { /* one broken view must not stop the others */ } });
const safeId = (s) => String(s).replace(/[^A-Za-z0-9._-]/g, '_').replace(/^[^A-Za-z0-9]+/, 'c').slice(0, 36) || 'unique()';

export function init(opts) { if (opts && opts.toast) toast = opts.toast; }
export function getState() { return state; }

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// 12 Dec 17:36
export const fmtWhen = (iso) => { const t = new Date(iso); return !iso || isNaN(t) ? '' : t.getDate() + ' ' + MON[t.getMonth()] + ' ' + String(t.getHours()).padStart(2, '0') + ':' + String(t.getMinutes()).padStart(2, '0'); };
const parseHist = (v) => { if (Array.isArray(v)) return v; try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a.filter((x) => x && x.text) : []; } catch (e) { return []; } };
const packHist = (list) => { const l = list.slice(-40); let t = JSON.stringify(l); while (t.length > 3900 && l.length > 1) { l.shift(); t = JSON.stringify(l); } return t; };
const norm = (d) => ({
  id: d.$id || d.id, claimNo: d.claimNo || d.$id || d.id, claimantId: d.claimantId || '', claimant: d.claimant || '',
  project: d.project || '', amount: Number(d.amount) || 0, date: d.date || '', paidBy: d.paidBy || '',
  status: STATUSES.includes(d.status) ? d.status : 'Pending', invoiceFileId: d.invoiceFileId || '', invoiceName: d.invoiceName || '',
  note: d.note || '', paidOn: d.paidOn || '',
  approvedByName: d.approved_by_name || '', approvedAt: d.approved_at || '', paidByName: d.paid_by_name || '', paidAt: d.paid_at || '', history: parseHist(d.history),
  product: d.product || '', gstBill: d.gst_bill || '', sample: d.sample === 'yes', createdAt: d.$createdAt || d.createdAt || '', updatedAt: d.$updatedAt || d.updatedAt || '',
});
const localLoad = () => { const l = ls.get(KEY_LOCAL, []); return Array.isArray(l) ? l : []; };
const sortNew = (l) => l.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || String(b.claimNo).localeCompare(String(a.claimNo)));

// Next claim number, e.g. CLM-0007 (one more than the highest number seen so far).
export function nextNo(skip = 0) {
  let n = 0;
  for (const c of state.claims) { if (c.sample) continue; const m = /(\d+)$/.exec(c.claimNo || ''); if (m) n = Math.max(n, +m[1]); }
  return 'CLM-' + String(n + 1 + skip).padStart(4, '0');
}

export function refresh(force) {
  if (busy) return busy;
  if (!force && Date.now() - lastAt < 2500) return Promise.resolve();
  busy = (async () => {
    try {
      const c = await aw.config();
      if (!c || !c.configured) { state.mode = 'local'; state.why = ''; state.claims = sortNew(localLoad().map(norm)); }
      else {
        const d = await aw.databases.listDocuments(c.databaseId, COL, [aw.Query.limit(500), aw.Query.orderDesc('$createdAt')]);
        state.claims = (d.documents || []).map(norm); state.mode = 'appwrite'; state.why = '';
        ls.set(KEY_CACHE, state.claims);
      }
    } catch (e) {
      state.mode = 'local'; state.why = aw.isFallbackError(e) ? 'Appwrite claims collection not reachable yet - claims are kept in this browser.' : aw.friendly(e);
      state.claims = sortNew(localLoad().map(norm));
    } finally { lastAt = Date.now(); busy = null; const sg = JSON.stringify(state.claims) + state.mode; if (sg !== sig) { sig = sg; notify(); } }
  })();
  return busy;
}

// Creates a claim (status Pending). d: claimantId, claimant, project, amount, date, paidBy, invoiceFileId, invoiceName, note
export async function add(d) {
  const base = { claimantId: d.claimantId || '', claimant: d.claimant || '', project: d.project || '', amount: +d.amount || 0, date: d.date || '', paidBy: d.paidBy || '', status: 'Pending', invoiceFileId: d.invoiceFileId || '', invoiceName: d.invoiceName || '', note: d.note || '', paidOn: '', product: String(d.product || '').slice(0, 160), gst_bill: d.gstBill === 'no' ? 'no' : 'yes' };
  const toBrowser = (claimNo) => {
    const list = localLoad(), row = { ...base, id: safeId(claimNo), claimNo, createdAt: new Date().toISOString() };
    list.unshift(row); ls.set(KEY_LOCAL, list); state.mode = 'local'; state.claims = sortNew(list.map(norm)); bcPost(); notify(); return norm(row);
  };
  await refresh(true);
  if (state.mode === 'local') return toBrowser(nextNo());
  const c = await aw.ready();
  for (let i = 0; i < 6; i++) {
    const claimNo = nextNo(i);
    try {
      let doc;
      try { doc = await aw.databases.createDocument(c.databaseId, COL, safeId(claimNo), { ...base, claimNo }); }
      catch (e) { if (!e || e.code !== 400) throw e; const { product, gst_bill, ...old } = base; doc = await aw.databases.createDocument(c.databaseId, COL, safeId(claimNo), { ...old, claimNo }); } // new columns not added yet
      const row = norm(doc); state.claims = sortNew([row, ...state.claims.filter((x) => x.id !== row.id)]); bcPost(); notify(); return row;
    } catch (e) {
      if (e.code === 409) { await refresh(true); continue; } // somebody else took that number
      if (aw.isFallbackError(e)) return toBrowser(claimNo);
      throw e;
    }
  }
  throw new Error('Could not get a free claim number. Please try again.');
}

// Moves a claim: Pending -> Approved -> Paid, or back (undo). opts.by = the logged-in person {name}. The name and time of who
// approved / paid are kept (approved_by_name, approved_at, paid_by_name, paid_at) and every step is written to the history.
export async function setStatus(id, status, opts = {}) {
  if (!STATUSES.includes(status)) throw new Error('Unknown status.');
  const row = state.claims.find((x) => x.id === id); if (!row) throw new Error('Claim not found.');
  const now = new Date().toISOString(), by = String((opts.by && opts.by.name) || 'Admin').slice(0, 120), when = fmtWhen(now), prev = row.status;
  const patch = { status, paidOn: status === 'Paid' ? now.slice(0, 10) : '' }, hist = (row.history || []).slice();
  if (status === 'Approved' && prev === 'Paid') { Object.assign(patch, { paid_by_name: '', paid_at: '' }); hist.push({ at: now, text: 'Payment undone by ' + by + ' on ' + when }); }
  else if (status === 'Approved') { Object.assign(patch, { approved_by_name: by, approved_at: now }); hist.push({ at: now, text: 'Approved by ' + by + ' on ' + when }); }
  else if (status === 'Paid') { Object.assign(patch, { paid_by_name: by, paid_at: now }); if (!row.approvedAt) Object.assign(patch, { approved_by_name: by, approved_at: now }); hist.push({ at: now, text: 'Paid by ' + by + ' on ' + when }); }
  else { Object.assign(patch, { approved_by_name: '', approved_at: '', paid_by_name: '', paid_at: '' }); hist.push({ at: now, text: 'Approval undone by ' + by + ' on ' + when }); }
  patch.history = packHist(hist);
  if (state.mode === 'local') {
    const list = localLoad(), t = list.find((x) => x.id === id);
    if (t) { Object.assign(t, patch); ls.set(KEY_LOCAL, list); }
    state.claims = sortNew(list.map(norm));
  } else {
    const c = await aw.ready();
    let d;
    try { d = await aw.databases.updateDocument(c.databaseId, COL, id, patch); }
    catch (e) { if (!e || e.code !== 400) throw e; d = await aw.databases.updateDocument(c.databaseId, COL, id, { status: patch.status, paidOn: patch.paidOn }); } // new columns not added yet
    Object.assign(row, norm(d));
  }
  bcPost(); notify();
}

// Demo claims (marked sample = 'yes' so they can be cleared again). items = list of documents with claimNo.
export async function loadDemo(items) {
  await refresh(true);
  const have = new Set(state.claims.map((c) => c.claimNo)); let n = 0; const stamp = Date.now();
  const todo = items.filter((it) => !have.has(it.claimNo)).reverse(); // created last = listed first
  if (state.mode === 'local') {
    const list = localLoad();
    todo.forEach((it, i) => { list.unshift({ ...it, id: safeId(it.claimNo), createdAt: new Date(stamp + i).toISOString() }); n++; });
    ls.set(KEY_LOCAL, list); state.claims = sortNew(list.map(norm));
  } else {
    const c = await aw.ready();
    for (const it of todo) { try { await aw.databases.createDocument(c.databaseId, COL, safeId(it.claimNo), it); n++; } catch (e) { if (!e || e.code !== 409) throw e; } }
    await refresh(true);
  }
  bcPost(); notify(); return n;
}
export async function clearDemo() {
  await refresh(true);
  const gone = state.claims.filter((c) => c.sample); if (!gone.length) return 0;
  if (state.mode === 'local') { const g = new Set(gone.map((c) => c.id)); const list = localLoad().filter((x) => !g.has(x.id)); ls.set(KEY_LOCAL, list); state.claims = sortNew(list.map(norm)); }
  else { const c = await aw.ready(); for (const g of gone) { try { await aw.databases.deleteDocument(c.databaseId, COL, g.id); } catch (e) { if (!e || e.code !== 404) throw e; } } await refresh(true); }
  bcPost(); notify(); return gone.length;
}

export function subscribe(fn) {
  subs.add(fn);
  if (!timer) timer = setInterval(() => { if (!document.hidden && subs.size) refresh(true); }, 5000);
  return () => subs.delete(fn);
}
