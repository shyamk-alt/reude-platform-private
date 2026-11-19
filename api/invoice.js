'use strict';
// AI invoice reading + review/confirm.
//  POST {action:'extract', name, mime, data(base64), by}        -> draft + checks (reads the file with a vision AI)
//  POST {action:'validate', draft, hash}                       -> checks again after the person edits the fields
//  POST {action:'confirm', draft, hash, data, links, ...}      -> saves the invoice, updates ONLY the matched purchase lines (invoice no, GST bill, GST amount) and empty vendor details. Never touches stock.
//  POST {action:'reject', draft, hash, reason, data}           -> saves it as rejected
//  GET  ?list=1 | ?file=<id> | ?models=1 | ?selftest=<id|list|all>
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const L = require('./_inv_logic.js'), X = require('./_inv_extract.js'), EXP = require('./_inv_expected.js'), LIB = require('./_lib.js');
const hits = new Map();
const rateHit = (req, max) => { const k = String(req.headers['x-forwarded-for'] || 'x').split(',')[0].trim(), now = Date.now(), a = (hits.get(k) || []).filter((t) => now - t < 60000); a.push(now); hits.set(k, a); if (hits.size > 2000) hits.clear(); return a.length > max; };
const kind = (b) => b.length > 4 && b.slice(0, 5).toString('latin1') === '%PDF-' ? 'application/pdf' : b.slice(0, 4).toString('hex') === '89504e47' ? 'image/png' : b.slice(0, 3).toString('hex') === 'ffd8ff' ? 'image/jpeg' : b.slice(0, 4).toString('latin1') === 'RIFF' && b.slice(8, 12).toString('latin1') === 'WEBP' ? 'image/webp' : null;
const EXT = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
const same = (req) => { const o = req.headers.origin; if (!o) return true; try { return new URL(o).host === req.headers.host; } catch (e) { return false; } };
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
// Same rule as the sir's notes: Admin / Procurement / Management / Engineer may upload, Admin / Procurement / Management may confirm. (The "acting as" selector is not real security.)
const CAN_UPLOAD = ['Admin', 'Procurement', 'Management', 'Engineer'], CAN_CONFIRM = ['Admin', 'Procurement', 'Management'];
const roleOf = (b) => String((b && b.by && b.by.role) || 'Admin');
const nameOf = (b) => LIB.clip((b && b.by && b.by.name) || 'Someone', 60);

async function sample(file, req) {
  try { return fs.readFileSync(path.join(process.cwd(), 'samples', file)); }
  catch (e) { const r = await fetch(`https://${req.headers.host}/samples/${file}`, { signal: AbortSignal.timeout(10000) }); if (!r.ok) throw new Error('sample not found: ' + file); return Buffer.from(await r.arrayBuffer()); }
}

// ---- saved invoices (private Vercel Blob: invoices/rec-<id>.json + invoices/file-<id>.<ext>)
let recCache = { at: 0, list: null };
async function records(force) {
  if (!force && recCache.list && Date.now() - recCache.at < 8000) return recCache.list;
  const { list } = await import('@vercel/blob'); const names = []; let cursor;
  do { const r = await list({ prefix: 'invoices/rec-', limit: 200, cursor }); r.blobs.forEach((b) => names.push(b.pathname)); cursor = r.hasMore ? r.cursor : null; } while (cursor && names.length < 400);
  const recs = (await Promise.all(names.map(async (pn) => { try { const g = await LIB.getBlob(pn, { useCache: false }); return g && g.statusCode === 200 ? JSON.parse(await new Response(g.stream).text()) : null; } catch (e) { return null; } }))).filter(Boolean);
  recs.sort((a, b) => String(b.ts || '').localeCompare(String(a.ts || '')));
  recCache = { at: Date.now(), list: recs }; return recs;
}
function dupIssues(d, hash, recs) {
  const ok = recs.filter((r) => r.status === 'confirmed'), out = [];
  const f = hash && ok.find((r) => r.hash === hash);
  if (f) out.push({ level: 'block', code: 'DUP_FILE', text: `This exact file was already confirmed as invoice ${f.invoiceNo} (${f.id}).`, waivable: false });
  const n = !f && d.invoiceNo && ok.find((r) => r.invoiceNo && L.norm(r.invoiceNo) === L.norm(d.invoiceNo) && ((d.vendor.gstin && r.vendorGstin === d.vendor.gstin) || (r.vendorName && d.vendor.name && L.sim(r.vendorName, d.vendor.name) >= 0.85)));
  if (n) out.push({ level: 'block', code: 'DUP_NUMBER', text: `Invoice ${d.invoiceNo} from ${d.vendor.name} was already confirmed (${n.id}).`, waivable: false });
  return out;
}
const checks = async (d, o) => { let dup = []; try { dup = dupIssues(d, o.hash, await records()); } catch (e) { /* storage not reachable: the other checks still run */ } return [...L.validate(d, { buyer: o.buyer }), ...dup]; };
const slim = (r) => ({ id: r.id, status: r.status, ts: r.ts, by: r.by, fileName: r.fileName, mime: r.mime, size: r.size, invoiceNo: r.invoiceNo, invoiceDate: r.invoiceDate, vendorName: r.vendorName, vendorGstin: r.vendorGstin, grandTotal: r.grandTotal, items: r.items, waiver: r.waiver, reason: r.reason, links: r.links, filledVendor: r.filledVendor, ai: r.ai, hasFile: !!r.fileKey });

async function save(b, status, d, hash, buf, mime, extra) {
  const id = 'INV-' + Date.now().toString(36).toUpperCase() + crypto.randomBytes(2).toString('hex').toUpperCase();
  let fileKey = null;
  if (buf) { fileKey = `invoices/file-${id}.${EXT[mime] || 'bin'}`; await LIB.putBlob(fileKey, buf, mime, { overwrite: false, suffix: false }); }
  const rec = { id, status, ts: new Date().toISOString(), by: { name: nameOf(b), role: roleOf(b) }, fileName: LIB.clip(b.name || '', 120), mime: mime || null, size: buf ? buf.length : null, hash: hash || null, fileKey,
    invoiceNo: d.invoiceNo, invoiceDate: d.invoiceDate, vendorName: d.vendor.name, vendorGstin: d.vendor.gstin, grandTotal: d.grandTotal, items: d.items.length, draft: d, ai: b.ai || null, ...extra };
  await LIB.putBlob(`invoices/rec-${id}.json`, JSON.stringify(rec), 'application/json', { overwrite: false, suffix: false });
  recCache = { at: 0, list: null }; return rec;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const q = req.query || {}, send = (c, o) => res.status(c).json(o);
  try {
    if (req.method === 'GET') {
      if (rateHit(req, 40)) return send(429, { error: 'Too many requests' });
      const ai = !!(process.env.GEMINI_API_KEY || process.env.GROQ_API_KEY);
      if (q.models) { const m = await X.models(process.env.GEMINI_API_KEY, process.env.GROQ_API_KEY); return send(200, { ai, gemini: m.gemini, groq: m.groq }); }
      if (q.list) return send(200, { invoices: (await records(true)).slice(0, 150).map(slim) });
      if (q.file) {
        const id = String(q.file); if (!/^INV-[A-Z0-9]{4,20}$/.test(id)) return send(400, { error: 'Bad id' });
        const g = await LIB.getBlob(`invoices/rec-${id}.json`, { useCache: false }); if (!g || g.statusCode !== 200) return send(404, { error: 'Not found' });
        const rec = JSON.parse(await new Response(g.stream).text()); if (!rec.fileKey) return send(404, { error: 'No file saved' });
        const f = await LIB.getBlob(rec.fileKey, { useCache: false }); if (!f || f.statusCode !== 200) return send(404, { error: 'File not found' });
        res.statusCode = 200; res.setHeader('Content-Type', rec.mime || 'application/octet-stream'); res.setHeader('Content-Disposition', 'inline'); res.setHeader('X-Content-Type-Options', 'nosniff');
        return res.end(Buffer.from(await new Response(f.stream).arrayBuffer()));
      }
      if (q.selftest) {
        if (q.selftest === 'list') return send(200, Object.entries(EXP).map(([id, e]) => ({ id, file: e.file, note: e.note })));
        if (q.selftest === 'notinvoice') { const b = Buffer.from('This is a plain text file. The upload must reject it.\n'); return send(200, { id: 'not_an_invoice.txt', rejected: !kind(b), detected: kind(b) }); }
        const one = async (id, model, provider) => {
          const t = EXP[id], got0 = Date.now();
          const buf = await sample(t.file, req);
          let r; try { r = await X.extract(buf, t.mime, provider, model); } catch (e) { return { id, file: t.file, ok: false, error: e.message, tried: e.tried }; }
          const d = L.clean(r.data), s = L.score(d, t.expect), issues = L.validate(d), block = issues.filter((i) => i.level === 'block').map((i) => i.code), warn = issues.filter((i) => i.level === 'warn').map((i) => i.code);
          const wantB = t.behaviour.block, bOk = wantB.length === block.length && wantB.every((c) => block.includes(c)), wOk = warn.length === 0 || t.behaviour.warn.length > 0;
          return { id, file: t.file, note: t.note, ok: true, provider: r.provider, model: r.model, ms: r.ms, fallbacks: r.tried, accuracy: s.accuracy, fields: s.fields, correct: s.correct, criticalAccuracy: s.criticalAccuracy, criticalFields: s.criticalFields, criticalCorrect: s.criticalCorrect, wrong: s.wrong,
            checks: { expectedBlocks: wantB, gotBlocks: block, gotWarnings: warn, pass: bOk && wOk, texts: issues.map((i) => i.level + ': ' + i.text) }, items: d.items.length, took: Date.now() - got0 };
        };
        if (q.selftest === 'all') {   // reads all built-in test invoices (4 at a time) and returns one summary
          const ids = Object.keys(EXP), out = []; for (let i = 0; i < ids.length; i += 4) out.push(...await Promise.all(ids.slice(i, i + 4).map((id) => one(id, q.model, q.provider))));
          const okR = out.filter((r) => r.ok), sum = (k) => okR.reduce((a, r) => a + r[k], 0);
          return send(200, { invoices: out.length, read: okR.length, fields: sum('fields'), correct: sum('correct'), accuracy: okR.length ? +(100 * sum('correct') / sum('fields')).toFixed(1) : null, criticalAccuracy: okR.length ? +(100 * sum('criticalCorrect') / sum('criticalFields')).toFixed(1) : null, checksPassed: okR.filter((r) => r.checks.pass).length,
            rows: out.map((r) => r.ok ? { id: r.id, model: r.model, ms: r.ms, accuracy: r.accuracy, critical: r.criticalAccuracy, wrong: r.wrong.length, checksPass: r.checks.pass } : { id: r.id, error: r.error }) });
        }
        if (!EXP[q.selftest]) return send(404, { error: 'unknown sample' });
        return send(200, await one(q.selftest, q.model, q.provider));
      }
      return send(200, { ai });
    }
    if (req.method !== 'POST') return send(405, { error: 'Use POST' });
    if (!same(req)) return send(403, { error: 'Cross-origin requests are not allowed' });
    if (rateHit(req, 25)) return send(429, { error: 'Too many invoices at once. Wait a minute.' });
    const b = LIB.body(req), buyer = b.buyer;
    if (b.action === 'validate') { const d = L.clean(b.draft || {}); return send(200, { draft: d, issues: await checks(d, { buyer, hash: b.hash }) }); }

    if (b.action === 'extract') {
      if (!CAN_UPLOAD.includes(roleOf(b))) return send(403, { error: `The ${roleOf(b)} role cannot upload invoices. Switch "Using the app as" to Admin, Procurement, Management or Engineer.` });
      const buf = Buffer.from(String(b.data || ''), 'base64');
      if (!buf.length) return send(400, { error: 'The file is empty.' });
      if (buf.length > 3.2 * 1024 * 1024) return send(413, { error: 'File is too big. Maximum 3 MB.' });
      const mime = kind(buf); if (!mime) return send(415, { error: 'This is not a real PDF or image (PNG, JPG, WEBP). It was rejected.' });
      const hash = sha(buf), r = await X.extract(buf, mime, b.provider), d = L.clean(r.data);
      return send(200, { draft: d, hash, issues: await checks(d, { buyer, hash }), ai: { provider: r.provider, model: r.model, ms: r.ms }, mime });
    }

    if (b.action === 'confirm' || b.action === 'reject') {
      if (!CAN_CONFIRM.includes(roleOf(b))) return send(403, { error: `The ${roleOf(b)} role cannot ${b.action} invoices. Switch "Using the app as" to Admin, Procurement or Management.` });
      const d = L.clean(b.draft || {}); let buf = null, mime = null;
      if (b.data) { buf = Buffer.from(String(b.data), 'base64'); if (buf.length > 3.2 * 1024 * 1024) return send(413, { error: 'File is too big. Maximum 3 MB.' }); mime = kind(buf); if (!mime) return send(415, { error: 'The attached file is not a real PDF or image.' }); }
      const hash = buf ? sha(buf) : (b.hash || null);
      if (b.action === 'reject') {
        const reason = LIB.clip(b.reason, 300).trim(); if (reason.length < 3) return send(422, { error: 'Please type a short reason for rejecting.' });
        const rec = await save(b, 'rejected', d, hash, buf, mime, { reason }); return send(200, { ok: true, id: rec.id, status: 'rejected' });
      }
      const issues = await checks(d, { buyer, hash }), blocks = issues.filter((i) => i.level === 'block'), hard = blocks.filter((i) => !i.waivable);
      if (hard.length) return send(422, { error: 'Cannot confirm: ' + hard.map((i) => i.text).join(' '), issues });
      const reason = LIB.clip(b.waive, 300).trim();
      if (blocks.length && reason.length < 5) return send(422, { error: 'Type a reason (at least 5 characters) to accept the invoice with these differences.', issues });
      const links = (Array.isArray(b.links) ? b.links : []).filter((x) => x && Number.isInteger(x.item) && x.item >= 0 && x.item < d.items.length && /^[\w.\-]{1,40}$/.test(String(x.lineId))).slice(0, 200);
      const tag = `${d.vendor.name || 'Vendor'} ${d.invoiceNo}`;
      let linked = [], filled = [], vendorId = /^[\w.\-]{1,60}$/.test(String(b.vendorId || '')) ? String(b.vendorId) : null, stateMissing = false;
      try {
        await LIB.mutate((st) => {
          linked = []; filled = [];
          for (const k of links) { const ln = (st.lines || []).find((x) => x.id === k.lineId); if (!ln) continue; ln.invoiceNo = d.invoiceNo; ln.gstBill = true; const t = d.items[k.item].tax; if (t != null) ln.gstAmount = t; ln.invoiceId = 'pending'; linked.push({ item: k.item, lineId: ln.id }); }
          const v = vendorId && b.fillVendor ? (st.vendors || []).find((x) => x.id === vendorId) : null;
          if (v) for (const f of ['gstin', 'address', 'phone', 'email', 'website']) if (!v[f] && d.vendor[f]) { v[f] = d.vendor[f]; filled.push(f); }
          LIB.pushNote(st, { title: `Invoice ${d.invoiceNo} confirmed`, body: `${tag}: Rs ${d.grandTotal}. ${linked.length} purchase line(s) updated. Stock is not changed (it changes at goods receipt).`, sev: 'info', link: '', key: 'inv:' + hash });
        });
      } catch (e) { if (e && e.status === 404) stateMissing = true; else throw e; }
      const rec = await save(b, 'confirmed', d, hash, buf, mime, { waiver: blocks.length ? { reason, codes: blocks.map((i) => i.code) } : null, links: linked, vendorId, filledVendor: filled });
      if (linked.length) { try { await LIB.mutate((st) => { for (const k of linked) { const ln = (st.lines || []).find((x) => x.id === k.lineId); if (ln && ln.invoiceId === 'pending') ln.invoiceId = rec.id; } }); } catch (e) { /* the link still has the invoice number; the id is only a pointer */ } }
      return send(200, { ok: true, id: rec.id, status: 'confirmed', linked: linked.length, filledVendor: filled, note: stateMissing ? 'Saved, but the shared workspace has no data yet, so no purchase line was updated.' : undefined });
    }
    return send(400, { error: 'Unknown action' });
  } catch (e) {
    console.error('invoice api:', e.message);
    return send(e.status && e.status >= 400 && e.status < 600 ? e.status : 500, { error: e.status === 501 ? 'AI reading is not set up on this site yet.' : 'Could not read this invoice. ' + String(e.message).slice(0, 300) });
  }
};
