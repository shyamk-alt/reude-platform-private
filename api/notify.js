'use strict';
// Manual "send the e-mail again" for one order. The automatic send happens inside api/state.js.
const L = require('./_lib.js');
const { processNotifications } = require('./_mail.js');
const S = require('./_stages.js');
module.exports = async (req, res) => {
  if (req.method !== 'POST') return L.send(res, 405, { error: 'Use POST' });
  if (!L.sameOrigin(req)) return L.send(res, 403, { error: 'Cross-origin requests are not allowed' });
  if (L.limited('notify:' + L.ip(req), 10, 60000)) return L.send(res, 429, { error: 'Too many requests' });
  try {
    const id = String(L.body(req).orderId || '');
    if (!L.ID_RE.test(id)) return L.send(res, 400, { error: 'Bad order id' });
    const out = await L.mutate(async (st) => {
      const o = (st.orders || []).find((x) => x.id === id && x.kind !== 'historical');
      if (!o) throw new L.HttpError(404, 'Order not found');
      if (!o.email) throw new L.HttpError(400, 'This order has no customer email. Add one first.');
      o.notifiedMilestone = Math.max(0, S.milestone(o) - 1);
      await processNotifications(st);
      return o.emailLog[o.emailLog.length - 1];
    });
    return L.send(res, 200, { ok: !!out.ok, entry: out });
  } catch (e) { return L.send(res, e.status || 500, { error: e.status ? e.message : 'Could not send right now.' }); }
};
