// lib/tickets.js - customer support tickets. Source of truth: the Appwrite "tickets" collection, so a ticket that arrives by
// e-mail (api/gmail.js imports it) or that somebody adds by hand is seen on every device. If Appwrite cannot be reached the
// tickets are kept in this browser so the screen still works. Status flow: Open -> In Progress -> Resolved.
import * as aw from '/lib/appwrite.js';

export const STATUSES = ['Open', 'In Progress', 'Resolved'];
export const PROBLEMS = ['Product not working', 'Not delivered / delayed', 'Damaged on arrival', 'Wrong item', 'Missing parts', 'Payment / invoice', 'Other'];
const COL = 'tickets', KEY_LOCAL = 'reude-tickets-local';
const ls = {
  get(k, d) { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* blocked */ } },
};
const state = { tickets: [], mode: 'loading', why: '' }; // mode: loading | appwrite | local
let sig = '', busy = null, lastAt = 0, bc = null, timer = null;
const subs = new Set();
try { bc = new BroadcastChannel('reude-tickets'); bc.onmessage = () => refresh(true); } catch (e) { /* not supported */ }
const bcPost = () => { try { bc && bc.postMessage(1); } catch (e) { /* ignore */ } };
const notify = () => subs.forEach((f) => { try { f(); } catch (e) { /* one broken view must not stop the others */ } });
const safeId = (s) => String(s).replace(/[^A-Za-z0-9._-]/g, '_').replace(/^[^A-Za-z0-9]+/, 't').slice(0, 36) || 'unique()';
export function getState() { return state; }

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const fmtWhen = (iso) => { const t = new Date(iso); return !iso || isNaN(t) ? '' : t.getDate() + ' ' + MON[t.getMonth()] + ' ' + t.getFullYear() + ', ' + String(t.getHours()).padStart(2, '0') + ':' + String(t.getMinutes()).padStart(2, '0'); };
const parseReplies = (v) => { if (Array.isArray(v)) return v; try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a.filter((x) => x && x.text) : []; } catch (e) { return []; } };
const packReplies = (list) => { const l = list.slice(-30); let t = JSON.stringify(l); while (t.length > 4800 && l.length > 1) { l.shift(); t = JSON.stringify(l); } return t; };
const norm = (d) => ({
  id: d.$id || d.id, ticketNo: d.ticketNo || d.$id || d.id, customerName: d.customerName || '', email: d.email || '', phone: d.phone || '',
  orderNo: d.orderNo || '', problemType: d.problemType || 'Other', message: d.message || '', date: d.date || d.$createdAt || d.createdAt || '',
  status: STATUSES.includes(d.status) ? d.status : 'Open', replies: parseReplies(d.replies), taskId: d.taskId || '', assignee: d.assignee || '',
  source: d.source || 'manual', gmailId: d.gmailId || '', createdBy: d.createdBy || '', sample: d.sample === 'yes', createdAt: d.$createdAt || d.createdAt || d.date || '',
});
const localLoad = () => { const l = ls.get(KEY_LOCAL, []); return Array.isArray(l) ? l : []; };
const sortNew = (l) => l.sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.ticketNo).localeCompare(String(a.ticketNo)));

export function nextNo(skip = 0) {
  let n = 0;
  for (const t of state.tickets) { if (t.sample) continue; const m = /(\d+)$/.exec(t.ticketNo || ''); if (m) n = Math.max(n, +m[1]); }
  return 'SUP-' + String(n + 1 + skip).padStart(4, '0');
}

export function refresh(force) {
  if (busy) return busy;
  if (!force && Date.now() - lastAt < 2500) return Promise.resolve();
  busy = (async () => {
    try {
      const c = await aw.config();
      if (!c || !c.configured) { state.mode = 'local'; state.why = ''; state.tickets = sortNew(localLoad().map(norm)); }
      else {
        const d = await aw.databases.listDocuments(c.databaseId, COL, [aw.Query.limit(500), aw.Query.orderDesc('$createdAt')]);
        state.tickets = sortNew((d.documents || []).map(norm)); state.mode = 'appwrite'; state.why = '';
      }
    } catch (e) {
      state.mode = 'local'; state.why = aw.isFallbackError(e) ? 'The Appwrite tickets collection is not reachable yet - tickets are kept in this browser.' : aw.friendly(e);
      state.tickets = sortNew(localLoad().map(norm));
    } finally { lastAt = Date.now(); busy = null; const sg = JSON.stringify(state.tickets) + state.mode; if (sg !== sig) { sig = sg; notify(); } }
  })();
  return busy;
}

// d: customerName, email, phone, orderNo, problemType, message, date, source, createdBy, sample
export async function add(d) {
  const base = {
    customerName: String(d.customerName || '').slice(0, 120), email: String(d.email || '').slice(0, 160), phone: String(d.phone || '').slice(0, 40),
    orderNo: String(d.orderNo || '').slice(0, 64), problemType: String(d.problemType || 'Other').slice(0, 64), message: String(d.message || '').slice(0, 5000),
    date: d.date || new Date().toISOString(), status: 'Open', replies: '[]', taskId: '', assignee: '', source: d.source || 'manual', gmailId: '', createdBy: String(d.createdBy || '').slice(0, 120), sample: d.sample ? 'yes' : '',
  };
  const toBrowser = (ticketNo) => {
    const list = localLoad(), row = { ...base, id: safeId(ticketNo), ticketNo, createdAt: new Date().toISOString() };
    list.unshift(row); ls.set(KEY_LOCAL, list); state.mode = 'local'; state.tickets = sortNew(list.map(norm)); bcPost(); notify(); return norm(row);
  };
  await refresh(true);
  if (state.mode === 'local') return toBrowser(nextNo());
  const c = await aw.ready();
  for (let i = 0; i < 6; i++) {
    const ticketNo = nextNo(i);
    try {
      const doc = await aw.databases.createDocument(c.databaseId, COL, safeId(ticketNo), { ...base, ticketNo });
      const row = norm(doc); state.tickets = sortNew([row, ...state.tickets.filter((x) => x.id !== row.id)]); bcPost(); notify(); return row;
    } catch (e) {
      if (e.code === 409) { await refresh(true); continue; }
      if (aw.isFallbackError(e)) return toBrowser(ticketNo);
      throw e;
    }
  }
  throw new Error('Could not get a free ticket number. Please try again.');
}

// patch keys: status, taskId, assignee, and addReply {by, text, mailed}. Other devices' replies are never lost: the newest copy is read first.
export async function update(id, patch) {
  const row = state.tickets.find((x) => x.id === id); if (!row) throw new Error('Ticket not found.');
  const apply = (cur) => {
    const out = {};
    if (patch.status) out.status = patch.status;
    if (patch.taskId != null) out.taskId = patch.taskId;
    if (patch.assignee != null) out.assignee = patch.assignee;
    if (patch.addReply) { const l = parseReplies(cur.replies); l.push({ at: new Date().toISOString(), by: String(patch.addReply.by || '').slice(0, 80), text: String(patch.addReply.text || '').slice(0, 1500), mailed: !!patch.addReply.mailed }); out.replies = packReplies(l); }
    return out;
  };
  if (state.mode === 'local') {
    const list = localLoad(), t = list.find((x) => x.id === id);
    if (t) { Object.assign(t, apply(t)); ls.set(KEY_LOCAL, list); }
    state.tickets = sortNew(list.map(norm));
  } else {
    const c = await aw.ready();
    const cur = await aw.databases.getDocument(c.databaseId, COL, id);
    const d = await aw.databases.updateDocument(c.databaseId, COL, id, apply(cur));
    Object.assign(row, norm(d));
  }
  bcPost(); notify();
}

export async function remove(id) {
  if (state.mode === 'local') { const list = localLoad().filter((x) => x.id !== id); ls.set(KEY_LOCAL, list); state.tickets = sortNew(list.map(norm)); }
  else { const c = await aw.ready(); try { await aw.databases.deleteDocument(c.databaseId, COL, id); } catch (e) { if (!e || e.code !== 404) throw e; } await refresh(true); }
  bcPost(); notify();
}

export async function clearDemo() {
  await refresh(true);
  const gone = state.tickets.filter((t) => t.sample); for (const g of gone) await remove(g.id);
  return gone.length;
}

export function subscribe(fn) {
  subs.add(fn);
  if (!timer) timer = setInterval(() => { if (!document.hidden && subs.size) refresh(true); }, 8000);
  return () => subs.delete(fn);
}
