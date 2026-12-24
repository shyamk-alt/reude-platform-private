// lib/tracking.js - ONE central order list that both the Orders page (seller) and the
// Live tracking page (customer) read. Source of truth: the Appwrite "orders" collection.
// If the Appwrite Project ID is not set yet, the same list is kept in this browser (demo mode)
// so the screens still work. Status flow (7 steps): Placed -> Assembly -> Testing -> Packed -> Shipped -> Out for Delivery -> Delivered.
// Appwrite stores placed, assembly, testing, packed, shipped, out_for_delivery, delivered (the old labels such as "Out for Delivery" are still read).
import * as aw from '/lib/appwrite.js';

export const STEPS = ['Placed', 'Assembly', 'Testing', 'Packed', 'Shipped', 'Out for Delivery', 'Delivered'];
export const VALUES = ['placed', 'assembly', 'testing', 'packed', 'shipped', 'out_for_delivery', 'delivered'];
// Accepts the new stored value (out_for_delivery) and the old label (Out for Delivery). -1 = not a known status.
export const stepIndex = (v) => VALUES.indexOf(String(v == null ? '' : v).trim().toLowerCase().replace(/[\s-]+/g, '_'));
export const pctOf = (idx) => (idx >= STEPS.length - 1 ? 100 : Math.floor((idx + 1) * 100 / STEPS.length)); // step 6 of 7 = 85%, step 3 of 7 = 42%
const parseHist = (h) => { try { const a = typeof h === 'string' ? JSON.parse(h || '[]') : h; return Array.isArray(a) ? a.filter((e) => e && stepIndex(e.s) >= 0).map((e) => ({ s: STEPS[stepIndex(e.s)], at: e.at || '', by: e.by || '' })) : []; } catch (e) { return []; } };
export const DEMO = [
  { orderId: 'REUDE101', customer: 'Skyline Agro Pvt Ltd', product: 'DynoX 20 Survey Drone', status: 'Placed', amount: 185000, date: '2026-12-01' },
  { orderId: 'REUDE102', customer: 'Nova Survey Works', product: 'Flight Controller Kit', status: 'Packed', amount: 42500, date: '2026-11-29' },
  { orderId: 'REUDE103', customer: 'Delta Aerial Labs', product: '6S Battery Pack (x4)', status: 'Shipped', amount: 96000, date: '2026-11-27' },
  { orderId: 'REUDE104', customer: 'Orbit Farms', product: 'Propeller Set 30 inch', status: 'Shipped', amount: 18400, date: '2026-11-25' },
  { orderId: 'REUDE105', customer: 'Vertex Infra', product: 'Gimbal Camera Module', status: 'Out for Delivery', amount: 128000, date: '2026-11-23' },
  { orderId: 'REUDE106', customer: 'Kite Logistics', product: 'Ground Control Station', status: 'Delivered', amount: 74500, date: '2026-11-18' },
];

const KEY_LOCAL = 'reude-orders-local', KEY_CACHE = 'reude-orders-cache';
const ls = {
  get(k, d) { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* blocked */ } },
};
const state = { orders: null, mode: 'loading', error: '', why: '' }; // mode: loading | appwrite | local | error
let toast = null, whoFn = null, canFn = null, timer = null, busy = null, lastAt = 0, bc = null;
const subs = new Set();
try { bc = new BroadcastChannel('reude-orders'); bc.onmessage = () => refresh(true); } catch (e) { /* not supported */ }

export function init(opts) { if (opts && opts.toast) toast = opts.toast; if (opts && opts.who) whoFn = opts.who; if (opts && opts.can) canFn = opts.can; }
const can = (k) => { try { return canFn ? canFn(k) !== false : true; } catch (e) { return true; } };
const who = () => { try { return (whoFn && whoFn()) || ''; } catch (e) { return ''; } };
export function getState() { return state; }

const norm = (d) => ({
  id: d.$id, orderId: d.orderId || d.$id, customer: d.customer || '', product: d.product || '',
  status: STEPS[Math.max(0, stepIndex(d.status))], history: parseHist(d.history), updatedBy: d.updatedBy || '', amount: Number(d.amount) || 0,
  date: d.date || d.$createdAt || '', trackingId: d.trackingId || d.orderId || d.$id, updatedAt: d.$updatedAt || d.updatedAt || '',
  courier: d.courier || '', courierId: d.courierId || '', courierLink: d.courierLink || '',
});
const normLocal = (d) => norm({ ...d, $id: d.id || d.orderId });
const demoDoc = (x) => ({ ...x, id: x.orderId, trackingId: x.orderId, updatedAt: new Date().toISOString() });
function localLoad() {
  let list = ls.get(KEY_LOCAL, null);
  if (!Array.isArray(list)) { list = DEMO.map(demoDoc); ls.set(KEY_LOCAL, list); }
  return list;
}
const localSave = (list) => ls.set(KEY_LOCAL, list);
const safeId = (s) => String(s).replace(/[^A-Za-z0-9._-]/g, '_').replace(/^[^A-Za-z0-9]+/, 'o').slice(0, 36) || 'unique()';
const bcPost = () => { try { bc && bc.postMessage(1); } catch (e) { /* ignore */ } };
const notify = () => subs.forEach((f) => { try { f(); } catch (e) { /* a broken view must not stop the others */ } });

// A change made on another device or tab: show the same toast the seller saw.
function detect(prev, next) {
  if (!prev || !next) return;
  const before = new Map(prev.map((o) => [o.id, o.status]));
  next.forEach((o) => { if (before.has(o.id) && before.get(o.id) !== o.status && toast) toast(`Tracking ${o.trackingId} updated to ${o.status}`, 'good'); });
}

// Reads the list (Appwrite, or this browser in demo mode). Never hangs: every request has a time limit.
export function refresh(force) {
  if (busy) return busy;
  if (!force && Date.now() - lastAt < 2500) return Promise.resolve();
  busy = (async () => {
    const prev = state.orders;
    try {
      const c = await aw.config();
      if (!c || !c.configured) { state.mode = 'local'; state.error = ''; state.why = ''; state.orders = localLoad().map(normLocal); }
      else {
        const d = await aw.databases.listDocuments(c.databaseId, 'orders', [aw.Query.limit(500)]);
        state.orders = (d.documents || []).map(norm); state.mode = 'appwrite'; state.error = ''; state.why = '';
        ls.set(KEY_CACHE, state.orders);
      }
      detect(prev, state.orders);
    } catch (e) {
      if (aw.isFallbackError(e)) { state.mode = 'local'; state.error = ''; state.why = aw.whyDown(e); state.orders = localLoad().map(normLocal); } // no red box: keep working in this browser
      else { state.mode = 'error'; state.error = aw.friendly(e); if (!state.orders) state.orders = ls.get(KEY_CACHE, []); }
    } finally { lastAt = Date.now(); busy = null; notify(); }
  })();
  return busy;
}

// "Update Status / Scan" (forward) and "Back" (undo): moves one order exactly one step, never skipping Assembly or Testing,
// and tells every open page. Each step keeps its date/time and who did it (history).
async function move(id, dir) {
  const o = (state.orders || []).find((x) => x.id === id);
  if (!o) return;
  if (!can(dir > 0 ? 'advance' : 'back')) { toast && toast('Your role cannot change the order status here.', 'bad'); return; }
  const by = who(), at = new Date().toISOString();
  const plan = (status, history) => {
    const i = Math.max(0, stepIndex(status)), j = i + dir;
    if (j > STEPS.length - 1) return { stop: `Tracking ${o.trackingId} is already Delivered` };
    if (j < 0) return { stop: `Tracking ${o.trackingId} is already at Placed` };
    const keep = parseHist(history).filter((e) => stepIndex(e.s) <= (dir > 0 ? i : j));
    if (dir > 0) keep.push({ s: STEPS[j], at, by });
    return { label: STEPS[j], hist: keep };
  };
  try {
    let label;
    if (state.mode === 'local') {
      const list = localLoad(), t = list.find((x) => x.id === id);
      const p = plan(t.status, t.history);
      if (p.stop) { toast && toast(p.stop, 'warn'); return; }
      label = p.label; t.status = label; t.history = p.hist; t.updatedAt = at; t.updatedBy = by; localSave(list);
      state.orders = list.map(normLocal);
    } else if (state.mode === 'appwrite') {
      const c = await aw.ready();
      const cur = await aw.databases.getDocument(c.databaseId, 'orders', id); // newest status, so two people cannot skip a step
      const p = plan(cur.status, cur.history);
      if (p.stop) { toast && toast(p.stop, 'warn'); refresh(true); return; }
      label = p.label;
      const body = { status: VALUES[stepIndex(label)], history: JSON.stringify(p.hist), updatedBy: by };
      let d;
      try { d = await aw.databases.updateDocument(c.databaseId, 'orders', id, body); }
      catch (e) { if (e.code !== 400) throw e; d = await aw.databases.updateDocument(c.databaseId, 'orders', id, { status: body.status }); } // history columns not added yet (run the Appwrite setup once)
      Object.assign(o, norm(d)); ls.set(KEY_CACHE, state.orders);
    } else throw new aw.AppwriteException('Cannot reach Appwrite.', 0, 'network');
    toast && toast(dir > 0 ? `Tracking ${o.trackingId} updated to ${label}` : `Tracking ${o.trackingId} moved back to ${label}`, 'good');
    bcPost(); notify();
  } catch (e) { toast && toast(aw.friendly(e), 'bad'); }
}
// Courier details (Amazon / Blue Dart / ...) typed on the order page: shown on the tracking page next to the steps.
export async function setShipping(orderId, s) {
  try {
    const patch = { courier: String(s.courier || '').slice(0, 60), courierId: String(s.courierId || '').slice(0, 80), courierLink: String(s.courierLink || '').slice(0, 400) };
    if (!state.orders) await refresh(true);
    const o = (state.orders || []).find((x) => x.orderId === orderId || x.id === orderId);
    if (!o) return;
    if (state.mode === 'appwrite') {
      const c = await aw.ready();
      try { await aw.databases.updateDocument(c.databaseId, 'orders', o.id, patch); } catch (e) { if (e.code !== 400) throw e; return; } // courier columns not added yet (run the Appwrite setup once)
    } else { const list = localLoad(), t = list.find((x) => x.id === o.id || x.orderId === orderId); if (t) { Object.assign(t, patch); localSave(list); } }
    Object.assign(o, patch); bcPost(); notify();
  } catch (e) { /* the order page already saved the details; the tracking copy is optional */ }
}
export const advance = (id) => move(id, 1);
export const back = (id) => move(id, -1);

// Production orders created in the platform are added to the same list (never overwritten).
export async function mirrorOrders(list) {
  if (!list || !list.length) return;
  const toBrowser = () => {
    const cur = localLoad(); let changed = false;
    list.forEach((x) => { if (!cur.some((o) => o.orderId === x.orderId)) { cur.unshift(demoDoc({ ...x, status: 'Placed', history: [{ s: 'Placed', at: new Date().toISOString(), by: who() }], updatedBy: who() })); changed = true; } });
    if (changed) { localSave(cur); bcPost(); refresh(true); }
  };
  const c = await aw.config();
  if (!c || !c.configured || state.mode === 'local') return toBrowser();
  let d;
  try { d = await aw.databases.listDocuments(c.databaseId, 'orders', [aw.Query.limit(500)]); } catch (e) { if (aw.isFallbackError(e)) return toBrowser(); throw e; }
  const have = new Set((d.documents || []).map((x) => x.orderId));
  let created = false;
  for (const x of list) {
    if (have.has(x.orderId)) continue;
    try {
      const base = { orderId: x.orderId, customer: x.customer, product: x.product, status: 'placed', amount: x.amount, date: x.date, trackingId: x.orderId };
      try { await aw.databases.createDocument(c.databaseId, 'orders', safeId(x.orderId), { ...base, history: JSON.stringify([{ s: 'Placed', at: new Date().toISOString(), by: who() }]), updatedBy: who() }); }
      catch (e) { if (e.code !== 400) throw e; await aw.databases.createDocument(c.databaseId, 'orders', safeId(x.orderId), base); } // history columns not added yet
      created = true;
    } catch (e) { if (e.code !== 409) throw e; }
  }
  if (created) { bcPost(); refresh(true); }
}

// Adds the 6 demo orders to an empty Appwrite collection (button on the empty screen).
export async function seedDemo() {
  try {
    const c = await aw.ready();
    for (const x of DEMO) {
      try { await aw.databases.createDocument(c.databaseId, 'orders', x.orderId, { ...x, status: VALUES[stepIndex(x.status)], trackingId: x.orderId }); } catch (e) { if (e.code !== 409) throw e; }
    }
    toast && toast('6 demo orders added', 'good'); bcPost(); refresh(true);
  } catch (e) { toast && toast(aw.friendly(e), 'bad'); }
}

export function subscribe(fn) {
  subs.add(fn);
  if (!timer) timer = setInterval(() => { if (!document.hidden) refresh(true); }, 4000);
  return () => { subs.delete(fn); if (!subs.size && timer) { clearInterval(timer); timer = null; } };
}

export function summary(list) {
  const l = list || [];
  return {
    total: l.length,
    transit: l.filter((o) => o.status === 'Shipped' || o.status === 'Out for Delivery').length,
    delivered: l.filter((o) => o.status === 'Delivered').length,
    revenue: l.reduce((s, o) => s + (Number(o.amount) || 0), 0),
  };
}

// ---------- views ----------
function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  Object.entries(attrs || {}).forEach(([k, v]) => {
    if (v == null || v === false) return;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
    else e.setAttribute(k, v === true ? '' : v);
  });
  kids.flat().forEach((c) => { if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c))); });
  return e;
}
const inr = (n) => '₹' + Number(n || 0).toLocaleString('en-IN');
const fmtDate = (d) => { const t = new Date(d); return !d || isNaN(t) ? '—' : t.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }); };
const fmtTime = (d) => { const t = new Date(d); return !d || isNaN(t) ? '' : t.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); };
const CHIP = { Placed: 'chip', Assembly: 'chip navy', Testing: 'chip navy', Packed: 'chip amber', Shipped: 'chip blue', 'Out for Delivery': 'chip orange', Delivered: 'chip green' };
const chip = (s) => h('span', { class: CHIP[s] || 'chip' }, s);

// Keeps a view up to date without a page refresh; redraws only when the data really changed.
function live(root, draw) {
  const sig = () => JSON.stringify([state.mode, state.error, state.orders]);
  let last = sig(); const born = Date.now();
  draw();
  const off = subscribe(() => {
    if (!root.isConnected) { if (root.__seen || Date.now() - born > 10000) off(); return; }
    root.__seen = true;
    const s = sig(); if (s === last) return; last = s; draw();
  });
  refresh(false);
}

function banner() {
  if (state.mode === 'error') return h('div', { class: 'callout bad trk-banner' }, state.error, ' ', h('button', { class: 'btn sm', onclick: () => refresh(true) }, 'Retry'));
  if (state.mode === 'local') return h('div', { class: 'callout trk-banner' }, h('b', null, 'Demo Mode'), ' - Orders saved in this browser. ', h('span', { class: 'muted' }, state.why || 'Demo data until the Appwrite Project ID is added to the site.'), ' ', state.why ? h('button', { class: 'btn sm', onclick: () => { aw.retry(); refresh(true); } }, 'Try Appwrite again') : null);
  return null;
}

export function ordersView() {
  const root = h('div', { class: 'trk col' });
  const draw = () => {
    const list = state.orders, kids = [banner()];
    if (!list) { root.replaceChildren(h('div', { class: 'muted' }, 'Loading orders…')); return; }
    const s = summary(list);
    kids.push(h('div', { class: 'grid g4 trk-kpis' },
      [['Total orders', s.total, ''], ['In transit', s.transit, 'Shipped or out for delivery'], ['Delivered', s.delivered, 'good'], ['Revenue', inr(s.revenue), 'all orders']]
        .map(([l, v, x]) => h('div', { class: 'card kpi' + (x === 'good' ? ' good' : '') }, h('div', { class: 'l' }, l), h('div', { class: 'v' }, v), x && x !== 'good' ? h('div', { class: 's' }, x) : null))));
    const flt = root.__f || '', shown = flt ? list.filter((o) => o.status === flt) : list;
    if (!list.length) {
      kids.push(h('div', { class: 'card' }, h('div', { class: 'bd trk-empty' }, h('b', null, 'No orders yet'),
        h('div', { class: 'muted' }, 'Orders you create appear here and on the Live tracking page.'),
        state.mode === 'appwrite' ? h('button', { class: 'btn primary', onclick: seedDemo }, 'Add 6 demo orders') : null)));
    } else {
      const sel = h('select', { class: 'trk-filter', 'aria-label': 'Filter by status', onchange: (e) => { root.__f = e.target.value; draw(); } },
        h('option', { value: '' }, 'All statuses'), STEPS.map((x) => h('option', { value: x, selected: x === flt }, x)));
      kids.push(h('div', { class: 'card' }, h('div', { class: 'hd' }, h('h2', null, 'Orders'), sel),
        h('div', { class: 'tbl-wrap' }, h('table', { class: 'trk-tbl' },
          h('thead', null, h('tr', null, ['Order ID', 'Customer', 'Date', 'Status', 'Amount', ''].map((t, i) => h('th', { class: i === 4 ? 'right' : '' }, t)))),
          h('tbody', null, shown.map((o) => {
            const done = o.status === 'Delivered', next = STEPS[STEPS.indexOf(o.status) + 1], first = o.status === 'Placed', prev = STEPS[STEPS.indexOf(o.status) - 1];
            return h('tr', { 'data-order': o.id },
              h('td', null, h('b', null, o.orderId)),
              h('td', null, o.customer, h('div', { class: 'small muted' }, o.product)),
              h('td', { class: 'nowrap' }, fmtDate(o.date)),
              h('td', null, chip(o.status)),
              h('td', { class: 'right num nowrap' }, inr(o.amount)),
              h('td', { class: 'right nowrap' }, h('div', { class: 'row gap-s trk-act' },
                can('back') ? h('button', { class: 'btn sm ghost', disabled: first, title: first ? 'Already at Placed' : 'Undo: back to ' + prev, 'data-back': o.id, onclick: () => back(o.id) }, '← Back') : null,
                can('advance') ? h('button', { class: 'btn sm ' + (done ? '' : 'blue'), disabled: done, title: done ? 'Already delivered' : 'Next step: ' + next, onclick: () => advance(o.id) }, done ? 'Delivered' : 'Update Status / Scan') : (done ? h('span', { class: 'small muted' }, 'Delivered') : null),
                can('track') ? h('a', { class: 'btn sm ghost', href: '#/track/' + encodeURIComponent(o.trackingId) }, 'Track') : null)));
          }))))));
    }
    root.replaceChildren(...kids.filter(Boolean));
  };
  live(root, draw);
  return root;
}

function timeline(o) {
  const idx = STEPS.indexOf(o.status), pct = pctOf(idx), delivered = idx === STEPS.length - 1;
  return h('div', { class: 'card trk-detail' }, h('div', { class: 'bd col' },
    h('div', { class: 'row wrap' }, h('div', { class: 'grow' }, h('div', { class: 'small muted' }, 'Tracking ID'), h('h2', { class: 'trk-id' }, o.trackingId)), chip(o.status)),
    h('div', { class: 'trk-meta' }, h('div', null, h('span', { class: 'muted' }, 'Product'), h('b', null, o.product)), h('div', null, h('span', { class: 'muted' }, 'Ordered'), h('b', null, fmtDate(o.date))), o.courier || o.courierId ? h('div', null, h('span', { class: 'muted' }, 'Courier'), h('b', null, [o.courier, o.courierId].filter(Boolean).join(' · ')), o.courierLink && /^https?:\/\//i.test(o.courierLink) ? h('a', { href: o.courierLink, target: '_blank', rel: 'noopener noreferrer' }, 'Track parcel ↗') : null) : null, h('div', null, h('span', { class: 'muted' }, 'Customer'), h('b', null, o.customer))),
    h('div', { class: 'trk-prog' }, h('div', { class: 'trk-bar' + (delivered ? ' done' : '') }, h('i', { style: { width: pct + '%' } })), h('span', { class: 'small muted' }, `${pct}% · step ${idx + 1} of ${STEPS.length}`)),
    h('ol', { class: 'trk-steps' }, STEPS.map((s, i) => {
      const cls = i < idx || delivered ? 'done' : i === idx ? 'cur' : 'todo';
      const e = (o.history || []).find((x) => x.s === s);
      const when = e && e.at ? (i === 0 ? fmtDate(e.at) : fmtTime(e.at)) : i === 0 ? fmtDate(o.date) : i === idx ? fmtTime(o.updatedAt) : cls === 'done' ? 'Completed' : '';
      const by = e ? e.by : i === idx ? o.updatedBy : '';
      return h('li', { class: cls, 'data-step': s }, h('span', { class: 'trk-dot' }, cls === 'done' ? '✓' : String(i + 1)), h('b', null, s), h('span', { class: 'small muted' }, when), by && cls !== 'todo' ? h('span', { class: 'small muted trk-by' }, 'by ' + by) : null);
    })),
    delivered ? h('div', { class: 'callout good' }, 'Delivered. Thank you for ordering with REUDE.') : h('div', { class: 'small muted' }, 'Next step: ' + STEPS[idx + 1] + '. This page updates by itself.')));
}

// Live tracking. No id = list of every Tracking ID; with an id = one shipment with its timeline.
export function liveView(id, opts = {}) {
  const root = h('div', { class: 'trk col' });
  const draw = () => {
    const list = state.orders, kids = [banner()];
    if (!list) { root.replaceChildren(h('div', { class: 'muted' }, 'Loading shipments…')); return; }
    if (id) {
      const o = list.find((x) => String(x.trackingId).toLowerCase() === String(id).toLowerCase() || x.id === id);
      if (o) kids.push(h('a', { class: 'btn sm ghost trk-back', href: '#/track' }, '← All shipments'), timeline(o));
      else if (!opts.fallback) kids.push(h('div', { class: 'card' }, h('div', { class: 'bd trk-empty' }, h('b', null, 'No shipment found for ' + id), h('div', { class: 'muted' }, 'Check the Tracking ID and try again.'), h('a', { class: 'btn primary', href: '#/track' }, 'See all shipments'))));
    } else {
      const input = h('input', { type: 'search', class: 'trk-q', placeholder: 'Enter a Tracking ID, e.g. REUDE103', 'aria-label': 'Tracking ID' });
      const go = () => { const v = input.value.trim(); if (v) location.hash = '#/track/' + encodeURIComponent(v); };
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
      kids.push(h('div', { class: 'row wrap' }, input, h('button', { class: 'btn blue', onclick: go }, 'Track'), h('span', { class: 'muted small grow' }, 'Pick a shipment to follow it from Placed to Delivered. It updates by itself.')));
      if (!list.length) kids.push(h('div', { class: 'card' }, h('div', { class: 'bd trk-empty' }, h('b', null, 'No shipments yet'), h('div', { class: 'muted' }, 'Create an order and its tracking appears here.'))));
      else kids.push(h('div', { class: 'grid g3 trk-cards' }, list.map((o) => {
        const idx = STEPS.indexOf(o.status), pct = pctOf(idx);
        return h('a', { class: 'card kpi trk-card', href: '#/track/' + encodeURIComponent(o.trackingId), 'data-track': o.trackingId },
          h('div', { class: 'row' }, h('b', { class: 'grow' }, o.trackingId), chip(o.status)),
          h('div', null, o.product),
          h('div', { class: 'trk-bar' + (idx === STEPS.length - 1 ? ' done' : '') }, h('i', { style: { width: pct + '%' } })),
          h('div', { class: 'small muted' }, `Step ${idx + 1} of ${STEPS.length} · ${o.status}`));
      })));
    }
    root.replaceChildren(...kids.filter(Boolean));
  };
  live(root, draw);
  return root;
}

try { window.reudeTracking = { refresh, advance, back, getState, mirrorOrders, setShipping, STEPS, pctOf }; } catch (e) { /* ignore */ }
