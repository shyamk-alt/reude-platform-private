'use strict';
// Automatic customer + worker messages: e-mail (Resend) and WhatsApp (Cloud API, optional). api/state.js calls processNotifications on every save.
const S = require('./_stages.js');
const WA = require('./_wa.js');
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const G = '#15803d', GD = '#14532d', GS = '#ecfdf3';

// ---- green + white template shell with the REUDE logo
function shell(company, inner) {
  return `<!doctype html><html><body style="margin:0;background:#f1f5f2;font-family:Arial,Helvetica,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f2;padding:20px 10px"><tr><td align="center">
<table width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #d9e6dd">
<tr><td style="background:${G};padding:16px 24px"><table cellpadding="0" cellspacing="0"><tr><td style="width:38px"><div style="width:34px;height:34px;border-radius:9px;background:#fff;color:${G};text-align:center;line-height:34px;font-size:20px;font-weight:800">R</div></td><td style="padding-left:10px;color:#fff;font-size:18px;font-weight:700">${esc(company.name)}</td></tr></table></td></tr>
<tr><td style="padding:24px">${inner}</td></tr>
<tr><td style="padding:14px 24px;background:${GS};font-size:12px;color:#4b5f52">${esc(company.name)}${company.phone ? ' &middot; ' + esc(company.phone) : ''}<br>You get this message because an order was placed with us. Reply to this email if anything looks wrong.</td></tr>
</table></td></tr></table></body></html>`;
}
const btn = (url, label) => `<p style="text-align:center;margin:22px 0 6px"><a href="${esc(url)}" style="background:${G};color:#fff;text-decoration:none;font-weight:700;padding:13px 26px;border-radius:8px;display:inline-block">${esc(label)}</a></p><p style="text-align:center;margin:0;font-size:12px;color:#6b7280">${esc(url)}</p>`;
const hi = (name) => `<p style="margin:0 0 6px;font-size:15px;color:#111827">Hi ${esc(name)},</p>`;
const title = (t) => `<p style="margin:0 0 14px;font-size:20px;font-weight:700;color:${GD}">${esc(t)}</p>`;
function bar(rows) {
  const done = rows.filter((r) => r.state === 'done').length + (rows.some((r) => r.state === 'now') ? 0.5 : 0), pct = Math.min(100, Math.round(done / rows.length * 100));
  return `<table width="100%" cellpadding="0" cellspacing="0" style="margin:4px 0 14px"><tr><td style="font-size:12px;color:#4b5f52;padding-bottom:5px">Progress &middot; <b>${pct}%</b></td></tr><tr><td style="background:#e5efe8;border-radius:6px;height:10px"><div style="width:${pct}%;background:${G};height:10px;border-radius:6px"></div></td></tr></table>`;
}
function steps(rows) {
  return '<table cellpadding="0" cellspacing="0" width="100%">' + rows.map((r) => {
    const done = r.state === 'done', now = r.state === 'now', col = done ? G : now ? '#2563eb' : '#9ca3af', icon = done ? '&#10004;' : now ? '&#9679;' : '&#9675;';
    const when = done ? (r.at ? S.fmtDT(r.at) : 'Done') : now ? `In progress &middot; expected ${S.fmtDay(r.expected)}` : `Expected ${S.fmtDay(r.expected)}`;
    return `<tr><td style="width:34px;padding:6px 0;vertical-align:top"><div style="width:26px;height:26px;border-radius:13px;background:${col};color:#fff;text-align:center;line-height:26px;font-size:14px">${icon}</div></td><td style="padding:6px 0;vertical-align:top"><div style="font-size:15px;font-weight:${now ? 700 : 600};color:${done || now ? '#0f2a1a' : '#6b7280'}">${esc(r.name)}</div><div style="font-size:12px;color:#6b7280">${when}</div></td></tr>`;
  }).join('') + '</table>';
}
const plain = (rows) => rows.map((r) => `${r.state === 'done' ? '[x]' : r.state === 'now' ? '[>]' : '[ ]'} ${r.name}${r.state === 'done' && r.at ? ' - ' + S.fmtDT(r.at) : r.state !== 'done' ? ' - expected ' + S.fmtDay(r.expected) : ''}`).join('\n');

// kind: received | production | dispatched | delivered | paid
function kindOf(m) { return m <= 1 ? 'received' : m >= 8 ? 'delivered' : 'production'; }
function buildEmail(o, productName, m, company, kind) {
  kind = kind || kindOf(m);
  const label = S.milestoneLabel(m), url = S.trackUrl(o.id), rows = S.stageRows(o), name = S.contactName(o), eta = o.forecastDate || o.committedDate;
  const what = `${esc(productName || 'Your product')} &times; ${esc(o.qty)}${eta && m < 8 ? ` &middot; expected delivery <b>${esc(S.fmtDay(eta))}</b>` : ''}`;
  let subject, head, intro, cta = 'Track your order', ctaUrl = url, extra = '', tline;
  if (kind === 'received') { subject = `Your REUDE order ${o.id} received`; head = `Your order ${o.id} received`; intro = 'Thank you for your order. We have received it and the team has started.'; tline = `Your REUDE order ${o.id} is received.`; }
  else if (kind === 'dispatched') { subject = `Your REUDE order ${o.id} has been dispatched`; head = `Your order ${o.id} is on the way`; intro = 'Your order has been dispatched. You can follow it on the tracking page.'; tline = `Your REUDE order ${o.id} has been dispatched.`; }
  else if (kind === 'delivered') { subject = `Your REUDE order ${o.id} is delivered`; head = `Your order ${o.id} is delivered`; intro = 'Thank you for choosing us. We hope you are happy with your order. Please tell us how it went — it takes 10 seconds.'; cta = 'Give feedback'; tline = `Your REUDE order ${o.id} is delivered. Thank you!`; }
  else if (kind === 'paid') {
    const t = S.invoiceTotals(o, (company.gstPct == null ? 18 : company.gstPct));
    subject = `Payment received for order ${o.id}`; head = `Payment received for ${o.id}`; intro = t.total ? `We received your payment of <b>Rs. ${esc(t.total.toLocaleString('en-IN'))}</b>. Thank you.` : 'We received your payment. Thank you.'; cta = 'Open invoice (PDF)'; ctaUrl = S.invoiceUrl(o.id); tline = `Payment received for ${o.id}. Invoice: ${ctaUrl}`;
  } else { subject = `Your REUDE order ${o.id} moved to ${label}`; head = `Your order ${o.id} moved to ${label}`; intro = 'Here is where your order is now.'; tline = `Your REUDE order ${o.id} moved to ${label}.`; }
  const body = hi(name) + title(head) + `<p style="margin:0 0 6px;font-size:14px;color:#374151">${intro}</p><p style="margin:0 0 14px;font-size:14px;color:#374151">${what}</p>` +
    (kind === 'paid' ? '' : bar(rows) + steps(rows)) + extra + btn(ctaUrl, cta);
  const text = `Hi ${name},\n\n${tline}\n${productName || ''} x ${o.qty}${eta && m < 8 ? ' - expected delivery ' + S.fmtDay(eta) : ''}\n\n` + (kind === 'paid' ? '' : plain(rows) + '\n\n') + `${cta}: ${ctaUrl}\n\n${company.name}`;
  return { subject, html: shell(company, body), text };
}
function buildWorkerEmail(t, o, company) {
  const url = S.taskUrl(o.id, t.worker), due = t.expected ? S.fmtDT(t.expected) : 'as soon as possible';
  const body = hi(t.worker) + title('New task: ' + t.name) + `<p style="margin:0 0 6px;font-size:14px;color:#374151">Order <b>${esc(o.id)}</b></p><p style="margin:0 0 6px;font-size:14px;color:#374151">Due: <b>${esc(due)}</b></p>${t.notes ? `<p style="margin:0 0 6px;font-size:14px;color:#374151">Notes: ${esc(t.notes)}</p>` : ''}` + btn(url, 'Open my tasks');
  return { subject: `New task: ${t.name} for ${o.id}`, html: shell(company, body), text: `Hi ${t.worker},\n\nNew task: ${t.name} for ${o.id}\nDue: ${due}\n${t.notes ? 'Notes: ' + t.notes + '\n' : ''}\nOpen: ${url}\n\n${company.name}` };
}
function buildTestEmail(company) {
  return { subject: `Test email from ${company.name}`, html: shell(company, title('Test email') + `<p style="margin:0;font-size:14px;color:#374151">Your email alerts are working. Customers will get messages like this when their order moves to the next stage.</p>`), text: `Test email from ${company.name}. Your email alerts are working.` };
}
const waStage = (o, m, kind) => {
  const name = S.contactName(o), url = S.trackUrl(o.id), label = S.milestoneLabel(m);
  if (kind === 'delivered') return `Hi ${name}, Your order ${o.id} is delivered. Thank you! Track here: ${url} - REUDE Technologies`;
  if (kind === 'dispatched') return `Hi ${name}, Your order ${o.id} has been dispatched. Track here: ${url} - REUDE Technologies`;
  if (kind === 'paid') return `Hi ${name}, Payment received for order ${o.id}. Thank you! Invoice: ${S.invoiceUrl(o.id)} - REUDE Technologies`;
  if (kind === 'received') return `Hi ${name}, Your order ${o.id} is received. Track here: ${url} - REUDE Technologies`;
  return `Hi ${name}, Your order ${o.id} is now in ${label} stage. Track here: ${url} - REUDE Technologies`;
};

async function sendMail({ to, subject, html, text }) {
  const key = process.env.RESEND_API_KEY;
  if (!key) return { ok: false, error: 'Email service is not configured' };
  const from = process.env.RESEND_FROM || 'REUDE Technologies <onboarding@resend.dev>';
  try {
    const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key }, body: JSON.stringify({ from, to: [to], subject, html, text }), signal: AbortSignal.timeout(8000) });
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.id) return { ok: true, id: j.id };
    return { ok: false, error: String(j.message || j.error || ('Resend error ' + r.status)).slice(0, 260) };
  } catch (e) { return { ok: false, error: 'Could not reach the email service' }; }
}

const companyOf = (state) => { const s = state.settings || {}; return { name: s.companyName || 'REUDE Technologies', phone: s.salesPhone || '', gstin: s.gstin || '', address: s.companyAddress || '', upiId: s.upiId || '', email: s.companyEmail || '', gstPct: s.gstPct == null ? 18 : s.gstPct }; };
const dispatchedOf = (state, o) => !!((o.trip && o.trip.status === 'On the way') || (state.units || []).some((u) => u.orderId === o.id && u.dispatch && u.dispatch.dispatched));
const keep = (arr, e, max = 30) => { arr.push(e); if (arr.length > max) arr.splice(0, arr.length - max); };

// stage moved / dispatched / paid -> message the customer once each (the o.notified* fields are the ledger; absent = not managed)
async function processNotifications(state) {
  const set = state.settings || {}, emailOn = set.emailOn !== false, waOn = set.waOn !== false, company = companyOf(state), t0 = Date.now(); let n = 0;
  const over = () => Date.now() - t0 > 9000;
  async function tellCustomer(o, m, kind, prodName) {
    const entry = { ts: new Date().toISOString(), milestone: m, label: kind === 'dispatched' ? 'Dispatched' : kind === 'paid' ? 'Payment received' : S.milestoneLabel(m) };
    if (!emailOn) { entry.ok = false; entry.error = 'Email is switched off in Admin settings'; }
    else if (!o.email) { entry.ok = false; entry.error = 'No customer email saved on this order'; }
    else { const r = await sendMail({ to: o.email, ...buildEmail(o, prodName, m, company, kind) }); Object.assign(entry, r, { to: o.email }); if (r.ok) n++; }
    keep(o.emailLog ||= [], entry);
    if (waOn && WA.configured() && S.validPhone(o.phone)) { const r = await WA.sendWA(o.phone, waStage(o, m, kind)); keep(o.waLog ||= [], { ts: entry.ts, label: entry.label, ok: r.ok, error: r.error, to: o.phone }); if (r.ok) n++; }
  }
  for (const o of state.orders || []) {
    if (o.kind === 'historical' || o.cancelled || o.notifiedMilestone == null) continue;
    const prodName = ((state.products || []).find((p) => p.id === o.productId) || {}).name, m = S.milestone(o);
    if (o.notifiedMilestone === 0) { if (over()) break; o.notifiedMilestone = Math.max(m, 1); await tellCustomer(o, 1, 'received', prodName); }   // brand-new order: one "order received" message
    else if (m > o.notifiedMilestone) { if (over()) break; o.notifiedMilestone = m; await tellCustomer(o, m, kindOf(m), prodName); }
    const disp = dispatchedOf(state, o), paid = !!(o.payment && o.payment.status === 'Received');
    if (o.notifiedDispatch === undefined) o.notifiedDispatch = disp; else if (disp && !o.notifiedDispatch) { o.notifiedDispatch = true; if (m < 8 && !over()) await tellCustomer(o, m, 'dispatched', prodName); }
    if (o.notifiedPaid === undefined) o.notifiedPaid = paid; else if (paid && !o.notifiedPaid) { o.notifiedPaid = true; if (!over()) await tellCustomer(o, m, 'paid', prodName); }
  }
  for (const t of state.wtasks || []) {
    if (t.notified !== false) continue;
    const o = (state.orders || []).find((x) => x.id === t.orderId); if (!o || o.cancelled) { t.notified = true; continue; }
    if (over()) break; t.notified = true;
    const log = t.notifyLog = [], ts = new Date().toISOString();
    if (t.email && emailOn) { const r = await sendMail({ to: t.email, ...buildWorkerEmail(t, o, company) }); log.push({ ts, via: 'email', ok: r.ok, error: r.error, to: t.email }); if (r.ok) n++; }
    if (waOn && WA.configured() && S.validPhone(t.phone)) { const r = await WA.sendWA(t.phone, `Hi, New Task: ${t.name} for ${o.id}, Due: ${t.expected ? S.fmtDT(t.expected) : 'as soon as possible'} - Open: ${S.taskUrl(o.id, t.worker)}`); log.push({ ts, via: 'whatsapp', ok: r.ok, error: r.error, to: t.phone }); if (r.ok) n++; }
  }
  return n;
}
module.exports = { buildEmail, buildWorkerEmail, buildTestEmail, sendMail, processNotifications, companyOf, waStage };
