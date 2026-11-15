'use strict';
// Shared database endpoint. GET returns the whole workspace state (or 'unchanged'); PUT saves it with an ETag check.
const L = require('./_lib.js');
const { processNotifications } = require('./_mail.js');
const MAX = 3.8 * 1024 * 1024;

async function backup(cur) { // safety net: keep a copy of the data before a save, at most one every 20 minutes
  try {
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
    const slot = stamp.slice(0, 10) + String(Math.floor(+stamp.slice(10, 12) / 20));
    await L.putBlob(`backup/state-${slot}.json`, JSON.stringify(cur), 'application/json', { overwrite: false, suffix: false });
  } catch (e) { /* exists already for this slot, or backup failed — never block a save */ }
}

module.exports = async (req, res) => {
  try {
    await L.requireUser(req);
    if (req.method === 'GET') {
      const etag = req.query && req.query.etag ? String(req.query.etag) : undefined;
      const cur = await L.readState({ ifNoneMatch: etag });
      if (cur.unchanged) return L.send(res, 200, { unchanged: true, etag: cur.etag });
      return L.send(res, 200, { etag: cur.etag, state: cur.state });
    }
    if (req.method !== 'PUT' && req.method !== 'POST') return L.send(res, 405, { error: 'Use GET or PUT' });
    if (!L.sameOrigin(req)) return L.send(res, 403, { error: 'Cross-origin requests are not allowed' });
    if (L.limited('state:' + L.ip(req), 90, 60000)) return L.send(res, 429, { error: 'Too many saves, slow down a little.' });
    const b = L.body(req), st = b.state;
    if (!st || st.version !== 1 || !Array.isArray(st.orders) || !Array.isArray(st.tasks) || !Array.isArray(st.lines) || !st.settings) return L.send(res, 400, { error: 'This is not a REUDE workspace.' });
    if (JSON.stringify(st).length > MAX) return L.send(res, 413, { error: 'Workspace is too large to save.' });
    const cur = await L.readState();
    if ((cur.etag || null) !== (b.etag || null)) return L.send(res, 409, { conflict: true, etag: cur.etag, state: cur.state });
    if (cur.state && st.orders.length < cur.state.orders.length) return L.send(res, 400, { error: 'Refusing to save: it would delete orders. Reload and try again.' });
    await processNotifications(st);
    if (cur.state) await backup(cur.state);
    let etag;
    try { etag = await L.writeState(st, cur.etag); }
    catch (e) { if (e instanceof L.Conflict) { const f = await L.readState(); return L.send(res, 409, { conflict: true, etag: f.etag, state: f.state }); } throw e; }
    const patch = {}, wpatch = {};
    for (const o of st.orders) if (o.notifiedMilestone != null) patch[o.id] = { notifiedMilestone: o.notifiedMilestone, notifiedDispatch: o.notifiedDispatch, notifiedPaid: o.notifiedPaid, emailLog: o.emailLog || [], waLog: o.waLog || [] };
    for (const t of st.wtasks || []) if (t.notified != null) wpatch[t.id] = { notified: t.notified, notifyLog: t.notifyLog || [] };
    return L.send(res, 200, { etag, patch, wpatch });
  } catch (e) {
    console.error('state', e && e.message);
    return L.send(res, e.status || 500, { error: e.status ? e.message : 'The shared database is not reachable right now.' });
  }
};
