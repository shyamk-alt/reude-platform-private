// lib/alerts.js - which alerts each person has already read. Stored in the Appwrite "notification_reads"
// collection (one document per person, the read alert ids joined by new lines), so "Mark all read" stays
// marked after a refresh and on every device. A copy is also kept in this browser, so the badge is right
// at once and still works if Appwrite cannot be reached. Marks are only ever added, never removed.
import * as aw from '/lib/appwrite.js';

const COL = 'notification_reads', SEP = '\n', MAXC = 11000;
const ls = {
  get(k, d) { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* blocked */ } },
};
const sets = new Map(), pulledAt = new Map(), dirty = new Set(), fails = new Map(), writing = new Set(), subs = new Set();
const info = { mode: 'loading', why: '' }; // loading | appwrite | local
let timer = null;
const docId = (u) => ('r_' + String(u).replace(/[^A-Za-z0-9._-]/g, '_')).slice(0, 36);
const mem = (u) => { let s = sets.get(u); if (!s) { s = new Set(ls.get('reude-alr:' + u, [])); sets.set(u, s); } return s; };
const saveLocal = (u) => ls.set('reude-alr:' + u, [...mem(u)].slice(-1500));
const fire = () => subs.forEach((f) => { try { f(); } catch (e) { /* one broken view must not stop the others */ } });
function merge(u, text) { const s = mem(u), n = s.size; String(text || '').split(SEP).forEach((k) => { if (k) s.add(k); }); return s.size !== n; }
function pack(u) { let a = [...mem(u)], t = a.join(SEP); while (t.length > MAXC && a.length > 1) { a = a.slice(Math.ceil(a.length * 0.1)); t = a.join(SEP); } return t; }
const down = (e) => { info.mode = 'local'; info.why = aw.isFallbackError(e) ? 'Appwrite notification_reads collection not reachable yet - read marks are kept in this browser.' : aw.friendly(e); };

export function getInfo() { return info; }
export function idOf(n) { return n.key || n.id; }
export function has(u, k) { return mem(u).has(k); }

// Reads this person's document from Appwrite and merges it into memory. Resolves true when something new arrived.
async function pull(u) {
  const c = await aw.config();
  if (!c || !c.configured) { info.mode = 'local'; info.why = ''; return false; }
  try {
    const d = await aw.databases.getDocument(c.databaseId, COL, docId(u));
    info.mode = 'appwrite'; info.why = '';
    const ch = merge(u, d.ids); if (ch) saveLocal(u); return ch;
  } catch (e) {
    if (e && e.type === 'document_not_found') { info.mode = 'appwrite'; info.why = ''; return false; }
    down(e); return false;
  }
}
// Called from every sidebar draw: loads (at most every 15 s) what this person has read on any device.
export function ensure(u) {
  mem(u);
  if (Date.now() - (pulledAt.get(u) || 0) < 15000) return;
  pulledAt.set(u, Date.now());
  pull(u).then((ch) => { if (dirty.has(u) && (fails.get(u) || 0) < 5) write(u); if (ch) fire(); });
}
// Marks alerts as read: memory and the browser copy at once, Appwrite right after.
export function mark(u, keys) {
  const s = mem(u), n = s.size; keys.forEach((k) => k && s.add(k));
  if (s.size === n) return;
  saveLocal(u); dirty.add(u); fails.set(u, 0); setTimeout(() => write(u), 100);
}
// Adds this browser's marks to the Appwrite document (read-modify-write union, so two devices never lose each other's marks).
async function write(u) {
  if (writing.has(u)) return; writing.add(u);
  try {
    const c = await aw.config();
    if (!c || !c.configured) { dirty.delete(u); info.mode = 'local'; return; }
    for (let i = 0; i < 4; i++) {
      let cur = null;
      try { cur = await aw.databases.getDocument(c.databaseId, COL, docId(u)); } catch (e) { if (!e || e.type !== 'document_not_found') throw e; }
      if (cur && merge(u, cur.ids)) saveLocal(u);
      const ids = pack(u);
      try {
        if (cur) await aw.databases.updateDocument(c.databaseId, COL, docId(u), { ids });
        else await aw.databases.createDocument(c.databaseId, COL, docId(u), { userId: String(u), ids });
        dirty.delete(u); fails.set(u, 0); info.mode = 'appwrite'; info.why = ''; return;
      } catch (e) { if (e && e.code === 409) continue; throw e; } // somebody wrote at the same moment: read again and retry
    }
  } catch (e) { fails.set(u, (fails.get(u) || 0) + 1); down(e); }
  finally { writing.delete(u); }
}
// fn runs when marks from another device arrive. Also starts the 15-second check for them.
export function subscribe(fn) {
  subs.add(fn);
  if (!timer) timer = setInterval(() => { if (!document.hidden) [...sets.keys()].forEach((u) => { pulledAt.set(u, 0); ensure(u); }); }, 15000);
  return () => subs.delete(fn);
}
