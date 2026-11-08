'use strict';
// Automatic stage e-mails through Resend (free plan). No button: api/state.js calls processNotifications on every save.
const S = require('./_stages.js');
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function buildEmail(o, productName, m, company) {
  const label = S.milestoneLabel(m), url = S.trackUrl(o.id), rows = S.stageRows(o);
  const eta = o.forecastDate || o.committedDate;
  const subject = `Your REUDE order ${o.id} moved to ${label}`;
  const steps = rows.map((r) => {
    const done = r.state === 'done', now = r.state === 'now';
    const icon = done ? '&#10004;' : now ? '&#9679;' : '&#9675;';
    const col = done ? '#16a34a' : now ? '#2563eb' : '#9ca3af';
    const when = done ? (r.at ? S.fmtDT(r.at) : 'Done') : now ? `In progress &middot; expected ${S.fmtDay(r.expected)}` : `Expected ${S.fmtDay(r.expected)}`;
    return `<tr><td style="width:34px;padding:7px 0;vertical-align:top"><div style="width:26px;height:26px;border-radius:13px;background:${col};color:#fff;text-align:center;line-height:26px;font-size:14px">${icon}</div></td>
<td style="padding:7px 0;vertical-align:top"><div style="font-size:15px;font-weight:${now ? 700 : 600};color:${done || now ? '#0b1b3a' : '#6b7280'}">${esc(r.name)}</div><div style="font-size:12px;color:#6b7280">${when}</div></td></tr>`;
  }).join('');
  const html = `<!doctype html><html><body style="margin:0;background:#f3f4f8;font-family:Arial,Helvetica,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f8;padding:20px 10px"><tr><td align="center">
<table width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#fff;border-radius:12px;overflow:hidden">
<tr><td style="background:#0b1b3a;color:#fff;padding:18px 24px;font-size:18px;font-weight:700">${esc(company.name)}</td></tr>
<tr><td style="padding:24px">
<p style="margin:0 0 6px;font-size:15px;color:#111827">Hi ${esc(S.contactName(o))},</p>
<p style="margin:0 0 14px;font-size:20px;font-weight:700;color:#0b1b3a">Your order ${esc(o.id)} moved to ${esc(label)}</p>
<p style="margin:0 0 16px;font-size:14px;color:#374151">${esc(productName || 'Your product')} &times; ${esc(o.qty)}${eta ? ` &middot; expected delivery <b>${esc(S.fmtDay(eta))}</b>` : ''}</p>
<table cellpadding="0" cellspacing="0" width="100%">${steps}</table>
<p style="text-align:center;margin:22px 0 6px"><a href="${esc(url)}" style="background:#2563eb;color:#fff;text-decoration:none;font-weight:700;padding:13px 26px;border-radius:8px;display:inline-block">Track your order</a></p>
<p style="text-align:center;margin:0;font-size:12px;color:#6b7280">${esc(url)}</p>
</td></tr>
<tr><td style="padding:14px 24px;background:#f9fafb;font-size:12px;color:#6b7280">${esc(company.name)}${company.phone ? ' &middot; ' + esc(company.phone) : ''}<br>You are receiving this because an order was placed with us. Reply to this email if anything looks wrong.</td></tr>
</table></td></tr></table></body></html>`;
  const text = `Hi ${S.contactName(o)},\n\nYour REUDE order ${o.id} moved to ${label}.\n${productName || ''} x ${o.qty}${eta ? ' - expected delivery ' + S.fmtDay(eta) : ''}\n\n` +
    rows.map((r) => `${r.state === 'done' ? '[x]' : r.state === 'now' ? '[>]' : '[ ]'} ${r.name}${r.state === 'done' && r.at ? ' - ' + S.fmtDT(r.at) : r.state !== 'done' ? ' - expected ' + S.fmtDay(r.expected) : ''}`).join('\n') +
    `\n\nTrack your order: ${url}\n\n${company.name}`;
  return { subject, html, text };
}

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

const companyOf = (state) => { const s = state.settings || {}; return { name: s.companyName || 'REUDE Technologies', phone: s.salesPhone || '', gstin: s.gstin || '', address: s.companyAddress || '', upiId: s.upiId || '', email: s.companyEmail || '' }; };

// stage moved forward -> e-mail the customer once per stage (o.notifiedMilestone is the ledger; absent = not managed)
async function processNotifications(state) {
  const t0 = Date.now(); let n = 0;
  for (const o of state.orders || []) {
    if (o.kind === 'historical' || o.cancelled || o.notifiedMilestone == null) continue;
    const m = S.milestone(o); if (m <= o.notifiedMilestone) continue;
    if (Date.now() - t0 > 9000) break;
    const entry = { ts: new Date().toISOString(), milestone: m, label: S.milestoneLabel(m) };
    o.notifiedMilestone = m;
    if (!o.email) { entry.ok = false; entry.error = 'No customer email saved on this order'; }
    else {
      const prod = (state.products || []).find((p) => p.id === o.productId);
      const r = await sendMail({ to: o.email, ...buildEmail(o, prod && prod.name, m, companyOf(state)) });
      Object.assign(entry, r, { to: o.email }); if (r.ok) n++;
    }
    (o.emailLog ||= []).push(entry); if (o.emailLog.length > 30) o.emailLog.splice(0, o.emailLog.length - 30);
  }
  return n;
}
module.exports = { buildEmail, sendMail, processNotifications, companyOf };
