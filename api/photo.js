'use strict';
// Streams a work photo from private storage. Paths carry a random suffix, so they cannot be guessed.
const { Readable } = require('stream');
const L = require('./_lib.js');
module.exports = async (req, res) => {
  const p = String((req.query && req.query.p) || '');
  if (!/^photos\/[A-Za-z0-9._\/-]{3,200}$/.test(p) || p.includes('..')) { res.statusCode = 400; return res.end('Bad path'); }
  try {
    const r = await L.getBlob(p);
    if (!r || r.statusCode !== 200) { res.statusCode = 404; return res.end('Not found'); }
    res.statusCode = 200; res.setHeader('Content-Type', r.blob.contentType || 'image/jpeg'); res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    Readable.fromWeb(r.stream).pipe(res);
  } catch (e) { res.statusCode = 502; res.end('Photo unavailable'); }
};
