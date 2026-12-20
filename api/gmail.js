'use strict';
// One endpoint for everything Gmail:  /api/gmail?action=...
//   status   GET   what is connected (never returns a secret)
//   notify   POST  { event: 'order_received' | 'new_ticket' | 'delivery_completed', data }  -> mail to Admin/CEO (delivery_completed: to the order's Admin, photo + bill attached)
//   poll     POST  import unread customer mail as Support tickets (the open app calls it every 5 minutes, and so does the GitHub schedule)
//   reply    POST  { to, subject, text }  -> mail to a customer who has a ticket
//   settings POST  { adminEmail }  -> saves the address that receives the notification mails
//   test     POST  sends a test mail to the Admin address
//   connect / callback  GET  one-time Google sign-in that prints the GMAIL_REFRESH_TOKEN to put in Vercel
// Environment variables only (see .env.example). If something is missing the answer is { sent:false } / { configured:false } and the site keeps working.
const L = require('./_lib.js');
const G = require('./_gmail.js');

const hostOf = (req) => String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
const originOf = (req) => { const h = hostOf(req); return h ? (/^localhost|^127\./.test(h) ? 'http://' : 'https://') + h : G.originOf(); };
const page = (res, status, title, html) => { res.statusCode = status; res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.setHeader('Cache-Control', 'no-store'); res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${G.esc(title)}</title><body style="font-family:system-ui,Arial;max-width:640px;margin:40px auto;padding:0 16px;line-height:1.5">${html}</body>`); };
const cookie = (req, k) => { const m = new RegExp('(?:^|;\\s*)' + k + '=([^;]+)').exec(req.headers.cookie || ''); return m ? m[1] : ''; };

module.exports = async (req, res) => {
  const url = new URL(req.url, 'http://x'), action = url.searchParams.get('action') || 'status';
  const c = G.cfg(); G.setOrigin(originOf(req));
  try {
    if (action === 'status') {
      const adm = await G.adminEmail();
      return L.send(res, 200, { ok: true, send: G.canSend(c), receive: G.canReceive(c), oauth: G.canOAuth(c), adminEmail: adm.email, adminFrom: adm.from, adminEmailFrom: adm.from, redirectUri: originOf(req) + '/api/gmail?action=callback' });
    }

    if (action === 'connect') {
      if (!G.canOAuth(c)) return page(res, 400, 'Gmail is not set up', '<h2>Gmail is not set up yet</h2><p>Add <b>GMAIL_CLIENT_ID</b> and <b>GMAIL_CLIENT_SECRET</b> in the Vercel project settings (Environment Variables), redeploy, then press <b>Connect Gmail</b> again. The steps are in <code>.env.example</code>.</p><p><a href="/">Back to the platform</a></p>');
      const state = require('crypto').randomBytes(16).toString('hex');
      const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      u.search = new URLSearchParams({ client_id: c.clientId, redirect_uri: originOf(req) + '/api/gmail?action=callback', response_type: 'code', scope: 'https://www.googleapis.com/auth/gmail.modify', access_type: 'offline', prompt: 'consent', state }).toString();
      res.statusCode = 302; res.setHeader('Set-Cookie', `gm_state=${state}; HttpOnly; Secure; SameSite=Lax; Path=/api/gmail; Max-Age=600`); res.setHeader('Location', u.toString()); return res.end();
    }
    if (action === 'callback') {
      if (!G.canOAuth(c)) return page(res, 400, 'Gmail is not set up', '<h2>Gmail is not set up yet</h2><p>GMAIL_CLIENT_ID / GMAIL_CLIENT_SECRET are missing.</p>');
      const code = url.searchParams.get('code'), st = url.searchParams.get('state');
      if (!code || !st || st !== cookie(req, 'gm_state')) return page(res, 400, 'Gmail connection failed', '<h2>The sign-in could not be checked</h2><p>Start again from <b>Settings → Connect Gmail</b>.</p>');
      const r = await fetch(G.tokenUrl(), { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code, client_id: c.clientId, client_secret: c.clientSecret, redirect_uri: originOf(req) + '/api/gmail?action=callback', grant_type: 'authorization_code' }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.refresh_token) return page(res, 400, 'Gmail connection failed', `<h2>Google did not give a refresh token</h2><p>${G.esc(j.error_description || j.error || 'Remove the old permission at myaccount.google.com/permissions and try again.')}</p>`);
      return page(res, 200, 'Gmail connected', `<h2>Almost done ✔</h2><p>Copy this value into Vercel → your project → Settings → Environment Variables as <b>GMAIL_REFRESH_TOKEN</b> (mark it Sensitive), then redeploy. Do not share it.</p><textarea readonly rows="4" style="width:100%;font-family:monospace" onclick="this.select()">${G.esc(j.refresh_token)}</textarea><p><a href="/">Back to the platform</a></p>`);
    }

    // everything below changes something or sends mail
    if (action === 'poll') {
      if (req.method !== 'POST' && req.method !== 'GET') return L.send(res, 405, { error: 'Use POST' });
      if (!G.canReceive(c)) { G.warn('GMAIL_CLIENT_ID / GMAIL_CLIENT_SECRET / GMAIL_REFRESH_TOKEN are not set - customer mail is not imported.'); return L.send(res, 200, { ok: true, configured: false, imported: 0 }); }
      if (L.limited('gm-poll', 1, 40000)) return L.send(res, 200, { ok: true, configured: true, imported: 0, throttled: true });
      return L.send(res, 200, await G.importMail());
    }
    if (req.method !== 'POST') return L.send(res, 405, { error: 'Use POST' });
    if (!L.sameOrigin(req)) return L.send(res, 403, { error: 'Not allowed' });
    const b = L.body(req);

    if (action === 'notify') {
      if (L.limited('gm-n:' + L.ip(req), 20, 3600000) || L.limited('gm-n', 120, 3600000)) return L.send(res, 429, { error: 'Too many notifications, try later' });
      const t = G.templateFor(String(b.event || ''), b.data && typeof b.data === 'object' ? b.data : {}, originOf(req));
      if (!t) return L.send(res, 400, { error: 'Unknown event' });
      if (!G.canSend(c)) { G.warn('GMAIL_USER / GMAIL_APP_PASSWORD are not set - notification mail skipped (the Dashboard bell still works).'); return L.send(res, 200, { ok: true, sent: false, reason: 'Gmail sending is not configured' }); }
      const delivery = b.event === 'delivery_completed', task = b.event === 'task_assigned', data = b.data && typeof b.data === 'object' ? b.data : {};
      if (task) {
        const who = await G.userRecipient(data.userId);
        if (!who.email) return L.send(res, 200, { ok: true, sent: false, reason: 'This team member has no e-mail address saved (Admin > Users & roles)' });
        const outT = await G.sendMail({ to: who.email, ...t });
        return L.send(res, 200, { ok: true, ...outT, to: who.email });
      }
      const adm = delivery ? await G.adminRecipient(data.adminId) : await G.adminEmail();
      if (!adm.email) { G.warn('ADMIN_EMAIL is not set (and no address is saved in Settings) - notification mail skipped.'); return L.send(res, 200, { ok: true, sent: false, reason: 'No Admin e-mail address is set (Settings page or ADMIN_EMAIL)' }); }
      const attachments = delivery ? await G.proofAttachments(data) : [];
      const out = await G.sendMail({ to: adm.email, ...t, ...(attachments.length ? { attachments } : {}) });
      return L.send(res, 200, { ok: true, ...out, to: adm.email, attached: attachments.length });
    }

    if (action === 'reply') {
      if (L.limited('gm-r:' + L.ip(req), 30, 3600000)) return L.send(res, 429, { error: 'Too many replies, try later' });
      const to = String(b.to || '').trim().toLowerCase(), text = G.clean(b.text, 4000).trim();
      if (!G.isEmail(to) || !text) return L.send(res, 400, { error: 'Customer e-mail and a message are required' });
      if (!G.canSend(c)) { G.warn('GMAIL_USER / GMAIL_APP_PASSWORD are not set - reply was saved but not e-mailed.'); return L.send(res, 200, { ok: true, sent: false, reason: 'Gmail sending is not configured' }); }
      const a = G.aw(); if (!a.ok) return L.send(res, 200, { ok: true, sent: false, reason: 'Appwrite is not configured on the server' });
      const tickets = await a.list('tickets', [{ method: 'equal', attribute: 'email', values: [to] }, { method: 'limit', values: [1] }]).catch(() => []);
      if (!tickets.length) return L.send(res, 200, { ok: true, sent: false, reason: 'That address has no support ticket (mail is only sent to customers who wrote to us)' });
      const no = G.oneLine(b.ticketNo || tickets[0].ticketNo, 40);
      const out = await G.sendMail({ to, replyTo: c.user, subject: G.oneLine(b.subject, 150) || `Re: your support request (${no})`, text: text + `\n\n-- REUDE Technologies support\nTicket ${no}`, html: `<div style="font-family:Arial,sans-serif;white-space:pre-wrap">${G.esc(text)}</div><p style="color:#6b7280;font-size:12px">REUDE Technologies support · Ticket ${G.esc(no)}</p>` });
      return L.send(res, 200, { ok: true, ...out });
    }

    if (action === 'settings') {
      if (L.limited('gm-s:' + L.ip(req), 20, 3600000)) return L.send(res, 429, { error: 'Too many changes, try later' });
      const email = String(b.adminEmail || '').trim().toLowerCase();
      if (!G.isEmail(email)) return L.send(res, 400, { error: 'That e-mail address does not look right.' });
      await G.saveAdminEmail(email);
      return L.send(res, 200, { ok: true, adminEmail: email });
    }

    if (action === 'test') {
      if (L.limited('gm-t:' + L.ip(req), 5, 600000)) return L.send(res, 429, { error: 'Please wait a few minutes before another test' });
      if (!G.canSend(c)) { G.warn('GMAIL_USER / GMAIL_APP_PASSWORD are not set.'); return L.send(res, 200, { ok: true, sent: false, reason: 'Gmail sending is not configured (GMAIL_USER and GMAIL_APP_PASSWORD)' }); }
      const adm = await G.adminEmail(); if (!adm.email) return L.send(res, 200, { ok: true, sent: false, reason: 'No Admin e-mail address is set' });
      const out = await G.sendMail({ to: adm.email, subject: 'REUDE platform - Gmail test', text: 'This is a test message from the REUDE platform. Gmail sending works.\n', html: '<p style="font-family:Arial">This is a test message from the REUDE platform. <b>Gmail sending works.</b></p>' });
      return L.send(res, 200, { ok: true, to: adm.email, ...out });
    }
    return L.send(res, 400, { error: 'Unknown action' });
  } catch (e) {
    console.error('[gmail] ' + action + ' failed: ' + (e && e.message));
    return L.send(res, 200, { ok: false, sent: false, error: String((e && e.message) || 'Gmail error').slice(0, 300) });
  }
};
