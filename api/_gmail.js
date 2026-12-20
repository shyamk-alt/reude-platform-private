'use strict';
// Gmail helpers for api/gmail.js. Everything is read from environment variables - nothing is hard-coded and nothing is logged.
//   Sending   (mail to Admin/CEO, replies):  GMAIL_USER + GMAIL_APP_PASSWORD   (SMTP, no extra packages)
//   Receiving (customer mail -> ticket):     GMAIL_CLIENT_ID + GMAIL_CLIENT_SECRET + GMAIL_REFRESH_TOKEN   (Gmail API)
//   Admin e-mail: Settings page (stored in Appwrite app_settings) or ADMIN_EMAIL.   See .env.example.
// Missing variables never break anything: the functions answer { configured:false } and the app keeps using the bell only.
const net = require('net');
const tls = require('tls');
const crypto = require('crypto');

const env = (k) => String(process.env[k] || '').trim();
const cfg = () => ({
  user: env('GMAIL_USER'), pass: env('GMAIL_APP_PASSWORD').replace(/\s+/g, ''),
  clientId: env('GMAIL_CLIENT_ID'), clientSecret: env('GMAIL_CLIENT_SECRET'), refresh: env('GMAIL_REFRESH_TOKEN'),
  adminEnv: env('ADMIN_EMAIL'),
});
const canSend = (c = cfg()) => !!(c.user && c.pass);
const canOAuth = (c = cfg()) => !!(c.clientId && c.clientSecret);
const canReceive = (c = cfg()) => canOAuth(c) && !!c.refresh;
const warn = (m) => console.warn('[gmail] ' + m);
const isEmail = (s) => /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]{2,}$/.test(String(s || '').trim());
const clean = (s, n = 200) => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, n);
const oneLine = (s, n = 200) => clean(s, n).replace(/[\r\n]+/g, ' ').trim();
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---------------------------------------------------------------- Appwrite (REST, no API key: the collections allow ANY)
function aw() {
  const pick = (a, d) => String(process.env['VITE_' + a] || process.env[a] || d || '').trim();
  const endpoint = pick('APPWRITE_ENDPOINT', 'https://cloud.appwrite.io/v1').replace(/\/+$/, ''), project = pick('APPWRITE_PROJECT_ID', ''), db = pick('APPWRITE_DATABASE_ID', 'reude_db');
  const bucket = pick('APPWRITE_BUCKET_ID', 'team_files');
  const ok = !!project && !/paste|your project/i.test(project);
  const call = async (method, path, body) => {
    const r = await fetch(endpoint + path, { method, headers: { 'X-Appwrite-Project': project, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(12000) });
    const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch (e) { /* not json */ }
    if (!r.ok) { const e = new Error((j && j.message) || ('Appwrite ' + r.status)); e.code = r.status; throw e; }
    return j;
  };
  const q = (o) => encodeURIComponent(JSON.stringify(o));
  return {
    ok, endpoint, project, bucket,
    list: (col, queries = [{ method: 'limit', values: [500] }]) => call('GET', `/databases/${db}/collections/${col}/documents?` + queries.map((x, i) => `queries[${i}]=${q(x)}`).join('&')).then((j) => j.documents || []),
    get: (col, id) => call('GET', `/databases/${db}/collections/${col}/documents/${encodeURIComponent(id)}`),
    create: (col, id, data) => call('POST', `/databases/${db}/collections/${col}/documents`, { documentId: id, data }),
    update: (col, id, data) => call('PATCH', `/databases/${db}/collections/${col}/documents/${encodeURIComponent(id)}`, { data }),
  };
}

// Admin address: the Settings page value wins, then ADMIN_EMAIL.
async function adminEmail() {
  const c = cfg(); const a = aw();
  if (a.ok) { try { const d = await a.get('app_settings', 'admin_email'); if (d && isEmail(d.value)) return { email: d.value.trim(), from: 'settings' }; } catch (e) { /* not set yet or collection missing */ } }
  return isEmail(c.adminEnv) ? { email: c.adminEnv, from: 'env' } : { email: '', from: '' };
}
// Delivery proof mail goes to the responsible Admin of that order (looked up in the shared data by user id, never typed by the browser).
// Falls back to the Settings / ADMIN_EMAIL address.
async function adminRecipient(adminId) {
  const id = String(adminId || '');
  if (/^[A-Za-z0-9_-]{1,40}$/.test(id)) {
    try {
      const st = (await require('./_lib.js').readState()).state;
      const u = st && Array.isArray(st.users) ? st.users.find((x) => x && x.id === id && x.role === 'Admin') : null;
      if (u && isEmail(u.email)) return { email: String(u.email).trim().toLowerCase(), name: oneLine(u.name, 80), from: 'user' };
    } catch (e) { /* shared data not readable here - use the default address */ }
  }
  const d = await adminEmail(); return { email: d.email, name: '', from: d.from };
}
// Any registered team member by id (used for task e-mails). The address always comes from the saved user list, never from the request.
async function userRecipient(userId) {
  const id = String(userId || '');
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) return { email: '', name: '' };
  try {
    const st = (await require('./_lib.js').readState()).state;
    const u = st && Array.isArray(st.users) ? st.users.find((x) => x && x.id === id) : null;
    if (u && isEmail(u.email)) return { email: String(u.email).trim().toLowerCase(), name: oneLine(u.name, 80) };
  } catch (e) { /* shared data not readable here */ }
  return { email: '', name: '' };
}
const FILE_ID = /^[A-Za-z0-9._-]{1,36}$/;
const proofIds = (d) => [['Delivery photo', d && d.photoId, d && d.photoName], ['Payment bill', d && d.billId, d && d.billName]].filter((x) => FILE_ID.test(String(x[1] || '')));
const proofLink = (id, download) => { const a = aw(); return `${a.endpoint}/storage/buckets/${encodeURIComponent(a.bucket)}/files/${encodeURIComponent(id)}/${download ? 'download' : 'view'}?project=${encodeURIComponent(a.project)}`; };
// Attaches the two proof files (read from the Appwrite bucket, which allows Any to read). More than ~15 MB in total is sent as links only.
async function proofAttachments(d, maxBytes = 15 * 1024 * 1024) {
  const a = aw(); if (!a.ok) return [];
  const out = []; let total = 0;
  for (const [label, id, name] of proofIds(d)) {
    try {
      const r = await fetch(proofLink(id, true), { headers: { 'X-Appwrite-Project': a.project }, signal: AbortSignal.timeout(15000) });
      if (!r.ok) continue;
      const buf = Buffer.from(await r.arrayBuffer()); total += buf.length;
      if (total > maxBytes) return [];
      out.push({ filename: safeName(name || (label.replace(/\s+/g, '-').toLowerCase() + '-' + id)), contentType: String(r.headers.get('content-type') || 'application/octet-stream').split(';')[0], content: buf });
    } catch (e) { warn('Could not attach ' + label + ': ' + e.message); }
  }
  return out;
}
async function saveAdminEmail(email) {
  const a = aw(); if (!a.ok) throw new Error('Appwrite is not configured on the server.');
  try { await a.update('app_settings', 'admin_email', { key: 'admin_email', value: email }); }
  catch (e) { if (e.code === 404) await a.create('app_settings', 'admin_email', { key: 'admin_email', value: email }); else throw e; }
}

// ---------------------------------------------------------------- SMTP (smtp.gmail.com:465, implicit TLS, AUTH LOGIN)
const hdr = (s) => { const t = oneLine(s, 300); return /^[\x20-\x7e]*$/.test(t) ? t : '=?UTF-8?B?' + Buffer.from(t, 'utf8').toString('base64') + '?='; };
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n');
const b64buf = (buf) => buf.toString('base64').replace(/(.{76})/g, '$1\r\n');
const safeName = (n) => String(n || 'file').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80) || 'file';
function buildMime({ from, to, subject, text, html, replyTo, attachments }) {
  const bd = 'reude_' + crypto.randomBytes(8).toString('hex'), mx = 'reudem_' + crypto.randomBytes(8).toString('hex');
  const files = (attachments || []).filter((a) => a && Buffer.isBuffer(a.content));
  const h = [`From: ${hdr('REUDE Platform')} <${from}>`, `To: <${oneLine(to)}>`, replyTo ? `Reply-To: <${oneLine(replyTo)}>` : null, `Subject: ${hdr(subject)}`, `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomBytes(12).toString('hex')}@reude.platform>`, 'MIME-Version: 1.0', files.length ? `Content-Type: multipart/mixed; boundary="${mx}"` : `Content-Type: multipart/alternative; boundary="${bd}"`].filter(Boolean);
  const part = (type, body) => `--${bd}\r\nContent-Type: ${type}; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(body)}\r\n`;
  const alt = part('text/plain', text) + (html ? part('text/html', html) : '') + `--${bd}--\r\n`;
  if (!files.length) return h.join('\r\n') + '\r\n\r\n' + alt;
  const att = files.map((a) => { const n = safeName(a.filename); return `--${mx}\r\nContent-Type: ${oneLine(a.contentType, 80) || 'application/octet-stream'}; name="${n}"\r\nContent-Disposition: attachment; filename="${n}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64buf(a.content)}\r\n`; }).join('');
  return h.join('\r\n') + '\r\n\r\n' + `--${mx}\r\nContent-Type: multipart/alternative; boundary="${bd}"\r\n\r\n` + alt + att + `--${mx}--\r\n`;
}
function smtpSend(opts) {
  const c = cfg();
  const host = env('GMAIL_SMTP_HOST') || 'smtp.gmail.com', port = +env('GMAIL_SMTP_PORT') || 465, secure = env('GMAIL_SMTP_TLS') !== '0';
  return new Promise((resolve, reject) => {
    const sock = secure ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
    let buf = '', waiter = null, done = false;
    const fail = (e) => { if (done) return; done = true; try { sock.destroy(); } catch (x) { /* ignore */ } reject(e instanceof Error ? e : new Error(String(e))); };
    const timer = setTimeout(() => fail(new Error('Gmail did not answer in time')), 20000);
    sock.setEncoding('utf8');
    sock.on('error', fail); sock.on('close', () => fail(new Error('Gmail closed the connection')));
    sock.on('data', (d) => {
      buf += d;
      for (;;) { // a reply is complete when its last line is "NNN text" (no dash)
        const lines = buf.split('\r\n'); if (lines.length < 2) return;
        const last = lines.slice(0, -1); const i = last.findIndex((l) => /^\d{3} /.test(l));
        if (i < 0) return;
        const reply = last.slice(0, i + 1); buf = lines.slice(i + 1).join('\r\n');
        const w = waiter; waiter = null; if (w) w({ code: +reply[i].slice(0, 3), text: reply.join('\n') });
      }
    });
    const read = () => new Promise((res) => { waiter = res; });
    const cmd = async (line, ok, mask) => { sock.write(line + '\r\n'); const r = await read(); if (!ok.includes(r.code)) throw new Error('Gmail refused ' + (mask || line.split(' ')[0]) + ' (' + r.code + ')'); return r; };
    (async () => {
      const g = await read(); if (g.code !== 220) throw new Error('Gmail greeting failed');
      await cmd('EHLO reude.platform', [250]);
      await cmd('AUTH LOGIN', [334]);
      await cmd(Buffer.from(c.user).toString('base64'), [334], 'the user name');
      await cmd(Buffer.from(c.pass).toString('base64'), [235], 'the App Password');
      await cmd(`MAIL FROM:<${c.user}>`, [250]);
      await cmd(`RCPT TO:<${oneLine(opts.to)}>`, [250, 251]);
      await cmd('DATA', [354]);
      await cmd(buildMime({ from: c.user, ...opts }) + '\r\n.', [250], 'the message');
      try { sock.write('QUIT\r\n'); } catch (e) { /* ignore */ }
      clearTimeout(timer); done = true; sock.destroy(); resolve(true);
    })().catch((e) => { clearTimeout(timer); fail(e); });
  });
}
async function sendMail(opts) {
  if (!canSend()) { warn('GMAIL_USER / GMAIL_APP_PASSWORD are not set - mail skipped (the Dashboard bell still works).'); return { sent: false, reason: 'Gmail sending is not configured (GMAIL_USER and GMAIL_APP_PASSWORD).' }; }
  if (!isEmail(opts.to)) return { sent: false, reason: 'No valid recipient address.' };
  await smtpSend(opts); return { sent: true };
}

// ---------------------------------------------------------------- mail templates (to Admin / CEO)
const tr = (k, v) => `<tr><td style="padding:6px 12px 6px 0;color:#4b5f52;vertical-align:top;white-space:nowrap">${esc(k)}</td><td style="padding:6px 0;color:#111827"><b>${esc(v)}</b></td></tr>`;
const wrap = (title, rows, link, label) => `<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px"><p style="font-size:18px;font-weight:700;color:#14532d;margin:0 0 12px">${esc(title)}</p><table cellpadding="0" cellspacing="0">${rows.map(([k, v]) => tr(k, v)).join('')}</table><p style="margin:18px 0 0"><a href="${esc(link)}" style="background:#15803d;color:#fff;text-decoration:none;font-weight:700;padding:11px 22px;border-radius:8px;display:inline-block">${esc(label)}</a></p><p style="color:#6b7280;font-size:12px;margin-top:18px">Sent automatically by the REUDE platform.</p></div>`;
const txt = (rows, link) => rows.map(([k, v]) => `${k}: ${v}`).join('\n') + '\n\n' + link + '\n';
function templateFor(event, d, origin) {
  if (event === 'order_received') {
    const no = oneLine(d.orderNo, 40), link = `${origin}/#/orders/${encodeURIComponent(no)}`;
    const rows = [['Order', no], ['Customer', oneLine(d.customer)], ['Product', oneLine(d.product)], ['Quantity', oneLine(d.qty, 12)], ['Amount', 'Rs. ' + Number(d.amount || 0).toLocaleString('en-IN')], ['Payment status', oneLine(d.payStatus, 30)], ['Delivery date', oneLine(d.deliveryDate, 30)]];
    return { subject: `New Order Received - Order #${no}`, text: txt(rows, link), html: wrap('New Order Received', rows, link, 'Open the order') };
  }
  if (event === 'delivery_completed') {
    const no = oneLine(d.orderNo, 40), product = oneLine(d.product, 120), link = `${origin}/#/payments/delivery`;
    const rows = [['Product', product], ['Customer', oneLine(d.customer)], ['Order ID', no], ['Delivery date', oneLine(d.deliveredAt, 40)], ['Amount', d.amount ? 'Rs. ' + Number(d.amount).toLocaleString('en-IN') : 'not set'], ['Delivered by', oneLine(d.by, 80) || '-'], ['Status', 'Waiting for Payment Approval']];
    const files = proofIds(d).map(([label, id]) => [label, proofLink(id, false)]);
    const a = (href, label) => `<a href="${esc(href)}" style="color:#15803d;font-weight:700">${esc(label)}</a>`;
    const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px"><p style="font-size:18px;font-weight:700;color:#14532d;margin:0 0 12px">Delivery Completed</p><table cellpadding="0" cellspacing="0">${rows.map(([k, v]) => tr(k, v)).join('')}</table>`
      + (files.length ? `<p style="margin:14px 0 0;color:#111827">${files.map(([l, u]) => a(u, 'Open ' + l.toLowerCase())).join(' &nbsp;·&nbsp; ')}<br><span style="color:#6b7280;font-size:12px">The same files are attached to this mail.</span></p>` : '')
      + `<p style="margin:18px 0 0"><a href="${esc(link)}" style="background:#15803d;color:#fff;text-decoration:none;font-weight:700;padding:11px 22px;border-radius:8px;display:inline-block">View Payment Page</a></p><p style="color:#6b7280;font-size:12px;margin-top:18px">Check the proof, then press Mark Paid on the Payments page. Sent automatically by the REUDE platform.</p></div>`;
    const text = rows.map(([k, v]) => `${k}: ${v}`).join('\n') + '\n' + files.map(([l, u]) => `${l}: ${u}`).join('\n') + '\n\nView Payment Page: ' + link + '\n';
    return { subject: `Delivery Completed - Order # ${no} - ${product}`, text, html };
  }
  if (event === 'task_assigned') {
    const no = oneLine(d.orderNo, 40), link = `${origin}/#/tasks`;
    const rows = [['Task', oneLine(d.taskTitle, 160)], ['Order', no || '-'], ['Customer', oneLine(d.customer) || '-'], ['Product', oneLine(d.product) || '-'], ['Assigned to', oneLine(d.assignee, 80) || '-'], ['Due', oneLine(d.due, 30) || 'as soon as possible']];
    return { subject: `New Task Assigned - ${oneLine(d.taskTitle, 100)}${no ? ' - Order ' + no : ''}`, text: txt(rows, link), html: wrap('New Task Assigned', rows, link, 'Open my tasks') };
  }
  if (event === 'new_ticket') {
    const no = oneLine(d.ticketNo, 40), link = `${origin}/#/support${no ? '/' + encodeURIComponent(no) : ''}`;
    const rows = [['Ticket', no], ['Customer', oneLine(d.customerName) || '-'], ['Email', oneLine(d.email, 160) || '-'], ['Phone', oneLine(d.phone, 40) || '-'], ['Order number', oneLine(d.orderNo, 64) || '-'], ['Problem type', oneLine(d.problemType, 64)], ['Message', clean(d.message, 5000)]];
    return { subject: `New Support Ticket - ${oneLine(d.customerName, 80) || 'Customer'} - ${oneLine(d.problemType, 64)}`, text: txt(rows, link), html: wrap('New Support Ticket', rows, link, 'Open the Support page').replace(/<b>([^<]*)<\/b><\/td><\/tr>/g, (m, v) => `<b style="white-space:pre-wrap;font-weight:600">${v}</b></td></tr>`) };
  }
  return null;
}

// ---------------------------------------------------------------- Gmail API (receive)
const apiBase = () => env('GMAIL_API_BASE') || 'https://gmail.googleapis.com/gmail/v1';
const tokenUrl = () => env('GMAIL_TOKEN_URL') || 'https://oauth2.googleapis.com/token';
async function accessToken() {
  const c = cfg();
  const r = await fetch(tokenUrl(), { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: c.clientId, client_secret: c.clientSecret, refresh_token: c.refresh, grant_type: 'refresh_token' }), signal: AbortSignal.timeout(12000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error('Google refused the saved Gmail connection (' + (j.error || r.status) + '). Connect Gmail again.');
  return j.access_token;
}
const gapi = async (tok, method, path, body) => {
  const r = await fetch(apiBase() + path, { method, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
  const j = await r.json().catch(() => ({})); if (!r.ok) { const e = new Error((j.error && j.error.message) || ('Gmail ' + r.status)); e.code = r.status; throw e; } return j;
};
const unb64 = (s) => Buffer.from(String(s || '').replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
const htmlToText = (h) => h.replace(/<(style|script)[\s\S]*?<\/\1>/gi, '').replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\n{3,}/g, '\n\n');
function bodyText(p) {
  let plain = '', html = '';
  (function walk(x) { if (!x) return; const t = String(x.mimeType || ''); if (x.body && x.body.data && !x.filename) { if (t === 'text/plain') plain += unb64(x.body.data) + '\n'; else if (t === 'text/html') html += unb64(x.body.data) + '\n'; } (x.parts || []).forEach(walk); })(p);
  return (plain.trim() ? plain : htmlToText(html)).replace(/\r/g, '').trim();
}
function parseFrom(v) {
  const s = String(v || ''); const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(s); const email = (m ? m[2] : s).trim().toLowerCase();
  let name = (m ? m[1] : '').trim(); if (!name) name = email.split('@')[0].replace(/[._-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  return { name: oneLine(name, 120), email: isEmail(email) ? email.slice(0, 160) : '' };
}
const PROBLEMS = [
  ['Wrong item', /wrong (item|product|model|colou?r|size)|different (item|product|model)|incorrect (item|product)/i],
  ['Damaged on arrival', /damag|crack|dent|scratch|broke(n)? (on|during|in) (arriv|transit|delivery)|arrived (broken|damaged)|smashed/i],
  ['Missing parts', /missing|not included|short ?(of|age)|less (quantity|parts|items)|incomplete (kit|box|set)/i],
  ['Not delivered / delayed', /not (yet )?(reach|receiv|deliver|arriv)|haven'?t (got|received)|hasn'?t (reach|arriv)|(delay|late)\b|where is my|still waiting|tracking|not delivered|didn'?t (get|receive)/i],
  ['Payment / invoice', /invoice|refund|payment|\bbill\b|\bgst\b|charged|receipt/i],
  ['Product not working', /not (working|work|turn|start|power|fly|charg)|doesn'?t (work|turn|start|fly|charge)|stopped working|malfunction|faulty|defect|error|issue with|problem with|not responding|won'?t (turn|start|fly)/i],
];
const classify = (t) => { for (const [k, re] of PROBLEMS) if (re.test(t)) return k; return 'Other'; };
function findOrder(t) {
  let m = /\bORD[-\s]?(\d{3,6})\b/i.exec(t); if (m) return 'ORD-' + m[1];
  m = /\bREUDE[-\s]?(\d{3,6})\b/i.exec(t); if (m) return 'REUDE' + m[1];
  m = /order\s*(?:no\.?|number|id|#)?\s*[:#-]?\s*([A-Z]{0,6}-?\d{3,10})/i.exec(t); return m ? m[1].toUpperCase() : '';
}
const findPhone = (t) => { const m = /(?:\+?91[\s-]?)?([6-9]\d{4}[\s-]?\d{5})/.exec(t); return m ? m[1].replace(/\D/g, '') : ''; };
function skipMail(h, from, own) {
  const g = (k) => String(h[k.toLowerCase()] || '').toLowerCase();
  if (!from.email || from.email === String(own || '').toLowerCase()) return true;
  if (/no-?reply|donotreply|mailer-daemon|postmaster|notifications?@/.test(from.email)) return true;
  if ((g('Auto-Submitted') && g('Auto-Submitted') !== 'no') || /bulk|list|junk/.test(g('Precedence')) || g('List-Unsubscribe')) return true;
  return false;
}
const safeId = (s) => String(s).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 36);

// Reads unread customer mail and creates one ticket per mail. Safe to run again: a mail is imported once (gmailId) and is then marked as read.
async function importMail({ max = 15 } = {}) {
  const c = cfg(), a = aw();
  if (!canReceive(c)) return { configured: false, imported: 0 };
  if (!a.ok) return { configured: true, ok: false, error: 'Appwrite is not configured on the server (VITE_APPWRITE_PROJECT_ID).' };
  const tok = await accessToken();
  const q = 'in:inbox is:unread -category:promotions -category:social -category:forums newer_than:14d';
  const list = await gapi(tok, 'GET', `/users/me/messages?maxResults=${max}&q=${encodeURIComponent(q)}`);
  const ids = (list.messages || []).map((x) => x.id); if (!ids.length) return { configured: true, ok: true, imported: 0, skipped: 0 };
  const existing = await a.list('tickets');
  const seen = new Set(existing.map((t) => t.gmailId).filter(Boolean)); let top = 0;
  existing.forEach((t) => { if (t.sample === 'yes') return; const m = /(\d+)$/.exec(t.ticketNo || ''); if (m) top = Math.max(top, +m[1]); });
  let imported = 0, skipped = 0; const made = [];
  const adm = await adminEmail();
  for (const id of ids) {
    const markRead = () => gapi(tok, 'POST', `/users/me/messages/${id}/modify`, { removeLabelIds: ['UNREAD'] }).catch(() => warn('Could not mark a mail as read (needs the gmail.modify permission); it will not be imported twice anyway.'));
    if (seen.has(id)) { await markRead(); skipped++; continue; }
    const msg = await gapi(tok, 'GET', `/users/me/messages/${id}?format=full`);
    const h = {}; ((msg.payload && msg.payload.headers) || []).forEach((x) => { h[String(x.name).toLowerCase()] = x.value; });
    const from = parseFrom(h.from);
    if (skipMail(h, from, c.user)) { await markRead(); skipped++; continue; }
    const subject = oneLine(h.subject || '(no subject)', 200), body = bodyText(msg.payload) || clean(msg.snippet, 500);
    const full = clean(`Subject: ${subject}\n\n${body}`, 5000), whole = subject + '\n' + body;
    const data = { customerName: from.name, email: from.email, phone: findPhone(whole), orderNo: findOrder(whole).slice(0, 64), problemType: classify(whole), message: full,
      date: msg.internalDate ? new Date(+msg.internalDate).toISOString() : new Date().toISOString(), status: 'Open', replies: '[]', taskId: '', assignee: '', source: 'gmail', gmailId: id, createdBy: 'Gmail', sample: '' };
    let doc = null;
    for (let i = 1; i <= 8 && !doc; i++) {
      const ticketNo = 'SUP-' + String(top + i).padStart(4, '0');
      try { doc = await a.create('tickets', safeId(ticketNo), { ...data, ticketNo }); top = top + i; made.push(doc); }
      catch (e) { if (e.code !== 409) throw e; }
    }
    if (!doc) throw new Error('Could not get a free ticket number.');
    seen.add(id); imported++; await markRead();
    // the browser shows the bell by itself when it loads the ticket; Admin also gets the mail
    if (canSend(c) && adm.email) { const t = templateFor('new_ticket', { ...data, ticketNo: doc.ticketNo }, originOf()); if (t) await sendMail({ to: adm.email, ...t }).catch((e) => warn('Admin mail failed: ' + e.message)); }
  }
  return { configured: true, ok: true, imported, skipped, tickets: made.map((d) => d.ticketNo) };
}
let _origin = '';
const originOf = () => _origin || env('PUBLIC_URL') || 'https://reude-platform.vercel.app';
const setOrigin = (o) => { _origin = o; };

module.exports = { userRecipient, adminRecipient, proofAttachments, cfg, canSend, canOAuth, canReceive, warn, isEmail, clean, oneLine, esc, aw, adminEmail, saveAdminEmail, sendMail, templateFor, importMail, accessToken, setOrigin, originOf, classify, findOrder, parseFrom, tokenUrl };
