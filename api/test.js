'use strict';
// Admin "Send test" buttons + connection status (booleans only, no secrets)
const L = require('./_lib.js');
const M = require('./_mail.js');
const WA = require('./_wa.js');
module.exports = async (req, res) => {
  try {
    if (req.method === 'GET') return L.send(res, 200, { email: { configured: !!process.env.RESEND_API_KEY, from: process.env.RESEND_FROM || 'REUDE Technologies <onboarding@resend.dev>', ownDomain: !!process.env.RESEND_FROM }, whatsapp: { configured: WA.configured(), template: !!process.env.WHATSAPP_TEMPLATE }, ai: { configured: !!process.env.GROQ_API_KEY } }, { 'Cache-Control': 'no-store' });
    if (req.method !== 'POST') return L.send(res, 405, { error: 'Use GET or POST' });
    if (!L.sameOrigin(req)) return L.send(res, 403, { error: 'Cross-origin requests are not allowed' });
    if (L.limited('test:' + L.ip(req), 6, 60000)) return L.send(res, 429, { error: 'Please wait a minute before sending another test.' });
    const b = L.body(req), kind = String(b.kind || ''), to = String(b.to || '').trim().slice(0, 120);
    let company = { name: 'REUDE Technologies', phone: '' };
    try { const cur = await L.readState(); if (cur.state) company = M.companyOf(cur.state); } catch (e) { /* defaults */ }
    if (kind === 'email') {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return L.send(res, 400, { ok: false, error: 'Enter a valid email address.' });
      const r = await M.sendMail({ to, ...M.buildTestEmail(company) });
      return L.send(res, r.ok ? 200 : 502, { ok: r.ok, error: r.error });
    }
    if (kind === 'whatsapp') {
      const r = await WA.sendWA(to, `Hi, this is a test message from ${company.name}. Your WhatsApp alerts are working.`);
      return L.send(res, r.ok ? 200 : (r.configured === false ? 200 : 502), { ok: r.ok, configured: r.configured, error: r.error });
    }
    return L.send(res, 400, { ok: false, error: 'Unknown test' });
  } catch (e) { console.error('test', e && e.message); return L.send(res, 500, { ok: false, error: 'Test failed. Please try again.' }); }
};
