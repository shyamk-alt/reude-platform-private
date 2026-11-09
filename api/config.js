'use strict';
// Public Supabase settings for the browser. Only the URL and the PUBLISHABLE key are ever returned.
module.exports = (req, res) => {
  const url = String(process.env.SUPABASE_URL || '').replace(/\/+$/, ''), key = String(process.env.SUPABASE_PUBLISHABLE_KEY || '');
  res.setHeader('Cache-Control', 'public, max-age=60');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (!url || !key) { res.statusCode = 200; return res.end(JSON.stringify({ configured: false })); }
  if (/^sb_secret_/.test(key)) { res.statusCode = 500; return res.end(JSON.stringify({ configured: false, error: 'A secret key must never be used in the browser. Use the publishable key.' })); }
  res.statusCode = 200; res.end(JSON.stringify({ configured: true, url, key }));
};
