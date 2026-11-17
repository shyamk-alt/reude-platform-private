'use strict';
// AI invoice reading. POST {action:'extract', name, mime, data(base64)} -> draft + checks. POST {action:'validate', draft} -> checks.
// GET ?models=1 shows which AI models the keys can use. GET ?selftest=<id|list> reads a built-in TEST invoice and scores it against the correct values.
const fs = require('fs'), path = require('path');
const L = require('./_inv_logic.js'), X = require('./_inv_extract.js'), EXP = require('./_inv_expected.js');
const hits = new Map();
const rateHit = (req, max) => { const k = String(req.headers['x-forwarded-for'] || 'x').split(',')[0].trim(), now = Date.now(), a = (hits.get(k) || []).filter((t) => now - t < 60000); a.push(now); hits.set(k, a); if (hits.size > 2000) hits.clear(); return a.length > max; };
const kind = (b) => b.length > 4 && b.slice(0, 5).toString('latin1') === '%PDF-' ? 'application/pdf' : b.slice(0, 4).toString('hex') === '89504e47' ? 'image/png' : b.slice(0, 3).toString('hex') === 'ffd8ff' ? 'image/jpeg' : b.slice(0, 4).toString('latin1') === 'RIFF' && b.slice(8, 12).toString('latin1') === 'WEBP' ? 'image/webp' : null;
const same = (req) => { const o = req.headers.origin; if (!o) return true; try { return new URL(o).host === req.headers.host; } catch (e) { return false; } };

async function sample(file, req) {
  try { return fs.readFileSync(path.join(process.cwd(), 'samples', file)); }
  catch (e) { const r = await fetch(`https://${req.headers.host}/samples/${file}`, { signal: AbortSignal.timeout(10000) }); if (!r.ok) throw new Error('sample not found: ' + file); return Buffer.from(await r.arrayBuffer()); }
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const q = req.query || {}, send = (c, o) => res.status(c).json(o);
  try {
    if (req.method === 'GET') {
      if (rateHit(req, 30)) return send(429, { error: 'Too many requests' });
      const ai = !!(process.env.GEMINI_API_KEY || process.env.GROQ_API_KEY);
      if (q.models) { const m = await X.models(process.env.GEMINI_API_KEY, process.env.GROQ_API_KEY); return send(200, { ai, gemini: m.gemini, groq: m.groq }); }
      if (q.selftest) {
        if (q.selftest === 'list') return send(200, Object.entries(EXP).map(([id, e]) => ({ id, file: e.file, note: e.note })));
        if (q.selftest === 'notinvoice') { const b = Buffer.from('This is a plain text file. The upload must reject it.\n'); return send(200, { id: 'not_an_invoice.txt', rejected: !kind(b), detected: kind(b) }); }
        const t = EXP[q.selftest]; if (!t) return send(404, { error: 'unknown sample' });
        const buf = await sample(t.file, req), got0 = Date.now();
        let r; try { r = await X.extract(buf, t.mime, q.provider, q.model); } catch (e) { return send(200, { id: q.selftest, file: t.file, ok: false, error: e.message, tried: e.tried }); }
        const d = L.clean(r.data), s = L.score(d, t.expect), issues = L.validate(d), block = issues.filter((i) => i.level === 'block').map((i) => i.code), warn = issues.filter((i) => i.level === 'warn').map((i) => i.code);
        const wantB = t.behaviour.block, bOk = wantB.length === block.length && wantB.every((c) => block.includes(c)), wOk = warn.length === 0 || t.behaviour.warn.length > 0;
        return send(200, { id: q.selftest, file: t.file, ok: true, provider: r.provider, model: r.model, ms: r.ms, fallbacks: r.tried, accuracy: s.accuracy, fields: s.fields, correct: s.correct, criticalAccuracy: s.criticalAccuracy, criticalFields: s.criticalFields, criticalCorrect: s.criticalCorrect, wrong: s.wrong,
          checks: { expectedBlocks: wantB, gotBlocks: block, gotWarnings: warn, pass: bOk && wOk, texts: issues.map((i) => i.level + ': ' + i.text) }, items: d.items.length, took: Date.now() - got0 });
      }
      return send(200, { ai });
    }
    if (req.method !== 'POST') return send(405, { error: 'Use POST' });
    if (!same(req)) return send(403, { error: 'Cross-origin requests are not allowed' });
    if (rateHit(req, 20)) return send(429, { error: 'Too many invoices at once. Wait a minute.' });
    let body = req.body; if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } } body = body || {};
    if (body.action === 'validate') { const d = L.clean(body.draft || {}); return send(200, { draft: d, issues: L.validate(d, { buyer: body.buyer }) }); }
    if (body.action !== 'extract') return send(400, { error: 'Unknown action' });
    const buf = Buffer.from(String(body.data || ''), 'base64');
    if (!buf.length) return send(400, { error: 'The file is empty.' });
    if (buf.length > 3.2 * 1024 * 1024) return send(413, { error: 'File is too big. Maximum 3 MB.' });
    const mime = kind(buf); if (!mime) return send(415, { error: 'This is not a real PDF or image (PNG, JPG, WEBP). It was rejected.' });
    const r = await X.extract(buf, mime, body.provider), d = L.clean(r.data);
    return send(200, { draft: d, issues: L.validate(d, { buyer: body.buyer }), ai: { provider: r.provider, model: r.model, ms: r.ms }, mime });
  } catch (e) {
    console.error('invoice api:', e.message);
    return send(e.status && e.status >= 400 && e.status < 600 ? e.status : 500, { error: e.status === 501 ? 'AI reading is not set up on this site yet.' : 'Could not read this invoice. ' + String(e.message).slice(0, 300) });
  }
};
