'use strict';
// Public, sanitised views (customer / worker / driver / website) and the few actions those pages may perform.
// Nothing here ever returns costing, vendors, purchase lines, customer phone/email or internal users.
const L = require('./_lib.js');
const S = require('./_stages.js');
const { processNotifications, companyOf } = require('./_mail.js');

const live = (st, id) => (st.orders || []).find((o) => o.id === id && o.kind !== 'historical' && !o.cancelled);
const prodOf = (st, o) => (st.products || []).find((p) => p.id === o.productId) || {};
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const diffDays = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);
const DESC = { DNX20: 'Thrust and torque test stand for motors up to 20 kg thrust. Measures thrust, torque, current, RPM, temperature and vibration with a DAQ board and the ROTRIX software.' };
const tripOf = (o) => o.trip ? { status: o.trip.status, startedAt: o.trip.startedAt || null, deliveredAt: o.trip.deliveredAt || null, driverName: o.trip.driverName || '', vehicle: o.trip.vehicle || '' } : null;

async function readGps(id) {
  try {
    const r = await L.getBlob(`gps/${id}.json`, { useCache: false });
    if (!r || r.statusCode !== 200) return null;
    const g = JSON.parse(await new Response(r.stream).text());
    return typeof g.lat === 'number' && typeof g.lng === 'number' ? g : null;
  } catch (e) { return null; }
}

async function track(st, o) {
  const tasks = (st.wtasks || []).filter((t) => t.orderId === o.id), eng = (st.tasks || []).filter((t) => t.orderId === o.id);
  const company = companyOf(st), set = st.settings || {}, now = Date.now();
  const wp = S.workProgress(tasks), ed = eng.filter((t) => t.status === 'Done').length;
  const forecast = o.delivered || o.forecastDate || o.committedDate || o.requiredDate || null, committed = o.committedDate || o.requiredDate || null;
  let extra = 0;
  for (const t of tasks) { const d = S.delayInfo(t, now); if (d && !d.done) extra = Math.max(extra, Math.ceil(d.ms / 864e5)); }
  const date = o.delivered || (forecast ? addDays(forecast, extra) : null);
  const dv = date && committed ? diffDays(committed, date) : 0;
  const tot = S.invoiceTotals(o, set.gstPct || 18);
  const trip = tripOf(o), gps = trip && trip.status === 'On the way' ? await readGps(o.id) : null;
  return {
    ok: true, now: new Date().toISOString(),
    order: { id: o.id, customer: o.customer, contactName: o.contactName || '', product: prodOf(st, o).name || '', qty: o.qty, status: o.status, stage: o.stage, milestone: S.milestone(o), createdTs: o.createdTs || null, createdAt: o.createdAt || null, requiredDate: o.requiredDate || null, committedDate: committed, forecastDate: forecast, delivered: o.delivered || null, deliveredAt: o.deliveredAt || null, atRisk: !!o.atRisk, stageTimes: o.stageTimes || {}, customerPO: o.customerPO || '', address: o.address || '', unitPrice: o.unitPrice || null, trip },
    prediction: { date, daysVsCommitted: dv, label: o.delivered ? 'Delivered' : dv <= 0 ? 'On time' : `${dv} day${dv > 1 ? 's' : ''} late`, basis: tasks.length ? `${wp.done} of ${wp.total} workshop tasks done` : eng.length ? `${ed} of ${eng.length} tasks done` : 'Based on the current plan' },
    work: { total: wp.total, done: wp.done, working: wp.working, pct: wp.pct },
    photos: tasks.filter((t) => t.photo).sort((a, b) => String(b.doneAt).localeCompare(String(a.doneAt))).slice(0, 24).map((t) => ({ url: t.photo, task: t.name, by: t.doneBy || t.worker, at: t.doneAt })),
    trip, gps,
    payment: o.unitPrice ? { enabled: true, status: (o.payment && o.payment.status) || 'Unpaid', subtotal: tot.sub, gst: tot.gst, gstPct: tot.gstPct, total: tot.total, upiId: set.upiId || '', upiLink: set.upiId ? S.upiLink({ vpa: set.upiId, name: company.name, amount: tot.total, note: o.id }) : '', ref: (o.payment && o.payment.ref) || '' } : { enabled: false },
    rating: o.rating ? { stars: o.rating.stars, comment: o.rating.comment || '', name: o.rating.name || '', ts: o.rating.ts } : null,
    company,
  };
}
function worker(st, o, w) {
  const all = (st.wtasks || []).filter((t) => t.orderId === o.id);
  const workers = [...new Map(all.map((t) => [L.norm(t.worker), t.worker])).values()];
  const me = w ? workers.find((n) => L.norm(n) === L.norm(w)) || null : null;
  const pub = (t) => ({ id: t.id, name: t.name, expected: t.expected || null, notes: t.notes || '', status: t.status, startedAt: t.startedAt || null, doneAt: t.doneAt || null, doneBy: t.doneBy || '', photo: t.photo || null, photoSkipped: !!t.photoSkipped });
  return { ok: true, now: new Date().toISOString(), order: { id: o.id, product: prodOf(st, o).name || '', qty: o.qty }, workers, me, tasks: me ? all.filter((t) => L.norm(t.worker) === L.norm(me)).map(pub) : [] };
}
async function driver(st, o) {
  const trip = tripOf(o) || { status: 'Not started' };
  return { ok: true, now: new Date().toISOString(), order: { id: o.id, product: prodOf(st, o).name || '', qty: o.qty, customer: o.customer, address: o.address || '', milestone: S.milestone(o) }, trip, gps: trip.status === 'On the way' ? await readGps(o.id) : null };
}
function site(st) {
  const company = companyOf(st), set = st.settings || {};
  const rated = (st.orders || []).filter((o) => o.kind !== 'historical' && !o.cancelled && o.rating && o.rating.stars);
  const reviews = rated.map((o) => ({ name: o.rating.name || S.contactName(o), stars: o.rating.stars, comment: o.rating.comment || '', ts: o.rating.ts, product: prodOf(st, o).name || '' })).sort((a, b) => String(b.ts).localeCompare(String(a.ts))).slice(0, 12);
  const avg = rated.length ? Math.round(rated.reduce((a, o) => a + o.rating.stars, 0) / rated.length * 10) / 10 : 0;
  return { ok: true, company: { ...company, whatsapp: set.salesPhone ? S.waNumber(set.salesPhone) : '' }, products: (st.products || []).map((p) => ({ id: p.id, name: p.name, revision: p.revision, alias: p.alias || '', desc: p.desc || DESC[p.code] || '', url: p.url || '' })), reviews, stats: { delivered: (st.orders || []).filter((o) => o.kind !== 'historical' && o.delivered).length, avg, count: rated.length } };
}

function findTask(st, o, taskId, w) {
  const t = (st.wtasks || []).find((x) => x.id === taskId && x.orderId === o.id);
  if (!t) throw new L.HttpError(404, 'Task not found');
  if (L.norm(t.worker) !== L.norm(w)) throw new L.HttpError(403, 'This task is assigned to someone else.');
  return t;
}
const ev = (t, type, by) => { (t.events ||= []).push({ ts: new Date().toISOString(), type, by }); };
const pubTask = (t) => ({ id: t.id, name: t.name, status: t.status, startedAt: t.startedAt || null, doneAt: t.doneAt || null, doneBy: t.doneBy || '', photo: t.photo || null });

async function savePhoto(orderId, taskId, dataUrl) {
  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) throw new L.HttpError(400, 'Photo must be a JPEG, PNG or WebP image.');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 900 * 1024) throw new L.HttpError(413, 'Photo is too large. Please try again (it is resized automatically).');
  const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
  const out = await L.putBlob(`photos/${orderId}/${taskId}.${ext}`, buf, 'image/' + m[1], { suffix: true });
  return '/api/photo?p=' + encodeURIComponent(out.pathname);
}

async function act(req, res) {
  if (!L.sameOrigin(req)) return L.send(res, 403, { ok: false, error: 'Cross-origin requests are not allowed' });
  const b = L.body(req), a = String(b.a || ''), me = L.ip(req);
  if (L.limited('pub:' + me, a === 'trip-gps' ? 12 : 40, 60000)) return L.send(res, 429, { ok: false, error: 'Too many requests, wait a moment.' });
  const id = String(b.id || '');
  if (a !== 'enquiry' && !L.ID_RE.test(id)) return L.send(res, 400, { ok: false, error: 'Bad order id' });

  if (a === 'enquiry') {
    if (L.limited('enq:' + me, 5, 3600000)) return L.send(res, 429, { ok: false, error: 'Too many enquiries from this device.' });
    const name = L.clip(b.name, 80).trim(), phone = L.clip(b.phone, 20).trim();
    if (!name || !S.validPhone(phone)) return L.send(res, 400, { ok: false, error: 'Please enter your name and a valid phone number.' });
    await L.mutate((st) => {
      (st.enquiries ||= []).push({ id: 'Q-' + L.pad((st.enquiries.length || 0) + 1), ts: new Date().toISOString(), name, phone, email: L.clip(b.email, 120), product: L.clip(b.product, 80), message: L.clip(b.message, 600) });
      L.pushNote(st, { title: `New enquiry from ${name}`, body: `${L.clip(b.product, 80) || 'General'} · ${phone}`, link: '#/alerts', sev: 'med' });
    });
    return L.send(res, 200, { ok: true });
  }

  if (a === 'trip-gps') { // no state read: tiny overwrite of one small file
    const lat = +b.lat, lng = +b.lng;
    if (!(lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180)) return L.send(res, 400, { ok: false, error: 'Bad position' });
    if (L.limited('gps:' + id, 4, 60000)) return L.send(res, 200, { ok: true, skipped: true });
    await L.putBlob(`gps/${id}.json`, JSON.stringify({ lat, lng, acc: Math.round(+b.acc || 0), ts: new Date().toISOString() }), 'application/json', { overwrite: true, suffix: false });
    return L.send(res, 200, { ok: true });
  }

  let photoUrl = null;
  if (a === 'task-done' && b.photo && !b.skipPhoto) photoUrl = await savePhoto(id, L.clip(b.taskId, 20).replace(/[^A-Za-z0-9-]/g, ''), b.photo);

  const out = await L.mutate(async (st) => {
    const o = live(st, id); if (!o) throw new L.HttpError(404, 'Order not found');
    const now = new Date().toISOString();
    switch (a) {
      case 'task-start': {
        const t = findTask(st, o, b.taskId, b.worker);
        if (t.status === 'Done') throw new L.HttpError(409, 'This task is already done.');
        if (t.status !== 'Working') { t.status = 'Working'; t.startedAt = now; ev(t, 'start', t.worker); L.pushNote(st, { title: `${t.worker} started ${t.name}`, body: o.id, link: `#/orders/${o.id}/tasks`, sev: 'info' }); }
        return { task: pubTask(t) };
      }
      case 'task-done': {
        const t = findTask(st, o, b.taskId, b.worker);
        if (t.status !== 'Done') {
          t.status = 'Done'; t.startedAt ||= now; t.doneAt = now; t.doneBy = t.worker;
          if (photoUrl) { t.photo = photoUrl; ev(t, 'photo', t.worker); } else t.photoSkipped = true;
          ev(t, 'done', t.worker);
          L.pushNote(st, { title: `${t.worker} finished ${t.name}`, body: `${o.id}${photoUrl ? ' · photo attached' : ''}`, link: `#/orders/${o.id}/tasks`, sev: 'good' });
          const all = st.wtasks.filter((x) => x.orderId === o.id);
          if (all.length && all.every((x) => x.status === 'Done')) L.pushNote(st, { title: `${o.id}: all ${all.length} workshop tasks are done`, body: 'Move the order to the next stage?', link: `#/orders/${o.id}/tasks`, sev: 'high', key: `wt-all:${o.id}:${all.length}` });
        }
        return { task: pubTask(t) };
      }
      case 'rate': {
        if (!S.isDelivered(o)) throw new L.HttpError(400, 'You can rate once the order is delivered.');
        if (o.rating) throw new L.HttpError(409, 'Thank you, this order is already rated.');
        const stars = Math.round(+b.stars); if (!(stars >= 1 && stars <= 5)) throw new L.HttpError(400, 'Choose 1 to 5 stars.');
        o.rating = { stars, comment: L.clip(b.comment, 500).trim(), name: L.clip(b.name, 60).trim() || S.contactName(o), ts: now };
        L.pushNote(st, { title: `${o.id}: customer rated ${stars}★`, body: o.rating.comment, link: `#/orders/${o.id}`, sev: stars >= 4 ? 'good' : 'high' });
        return { rating: o.rating };
      }
      case 'pay-claim': {
        if (!o.unitPrice) throw new L.HttpError(400, 'Payment is not enabled for this order.');
        if (!o.payment || o.payment.status !== 'Received') { o.payment = { ...(o.payment || {}), status: 'Claimed', ref: L.clip(b.ref, 40), ts: now }; L.pushNote(st, { title: `${o.id}: customer says payment is done`, body: o.payment.ref ? 'Ref ' + o.payment.ref : 'Please confirm in your UPI app.', link: `#/orders/${o.id}`, sev: 'high' }); }
        return {};
      }
      case 'trip-start': {
        if (S.isDelivered(o)) throw new L.HttpError(409, 'This order is already delivered.');
        o.trip = { ...(o.trip || {}), status: 'On the way', startedAt: o.trip && o.trip.status === 'On the way' ? o.trip.startedAt : now, driverName: L.clip(b.driverName, 60) || (o.driver && o.driver.name) || '', vehicle: L.clip(b.vehicle, 30) || (o.driver && o.driver.vehicle) || '' };
        L.pushNote(st, { title: `${o.id}: out for delivery`, body: o.trip.driverName ? 'Driver ' + o.trip.driverName : '', link: `#/orders/${o.id}`, sev: 'info', key: `trip:${o.id}:${o.trip.startedAt}` });
        await processNotifications(st);
        return { trip: tripOf(o) };
      }
      case 'trip-delivered': {
        o.trip = { ...(o.trip || {}), status: 'Delivered', deliveredAt: now, note: L.clip(b.note, 200) };
        L.pushNote(st, { title: `${o.id}: driver marked delivered`, body: 'Record the delivery in the Dispatch tab to close the order.', link: `#/orders/${o.id}/dispatch`, sev: 'high' });
        await processNotifications(st);
        return { trip: tripOf(o) };
      }
      default: throw new L.HttpError(400, 'Unknown action');
    }
  });
  return L.send(res, 200, { ok: true, ...out });
}

module.exports = async (req, res) => {
  try {
    if (req.method === 'POST') return await act(req, res);
    if (req.method !== 'GET') return L.send(res, 405, { ok: false, error: 'Use GET or POST' });
    if (L.limited('pubget:' + L.ip(req), 240, 60000)) return L.send(res, 429, { ok: false, error: 'Too many requests, wait a moment.' });
    const q = req.query || {}, t = String(q.t || ''), id = String(q.id || '');
    const cur = await L.readState();
    if (!cur.state) return L.send(res, 404, { ok: false, error: 'No data yet.' });
    if (t === 'site') return L.send(res, 200, site(cur.state), { 'Cache-Control': 'public, max-age=30' });
    if (!L.ID_RE.test(id)) return L.send(res, 400, { ok: false, error: 'Bad order id' });
    const o = live(cur.state, id); if (!o) return L.send(res, 404, { ok: false, error: `We could not find order ${id}. Please check the link.` });
    if (t === 'track') return L.send(res, 200, await track(cur.state, o));
    if (t === 'worker') return L.send(res, 200, worker(cur.state, o, q.w));
    if (t === 'driver') return L.send(res, 200, await driver(cur.state, o));
    return L.send(res, 400, { ok: false, error: 'Unknown view' });
  } catch (e) {
    console.error('public', e && e.message);
    return L.send(res, e.status || 500, { ok: false, error: e.status ? e.message : 'Something went wrong. Please try again.' });
  }
};
