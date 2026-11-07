// Temporary diagnostic: checks the Gemini key works. Returns only ok / error text, never the key.
module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(200).json({ ok: false, error: 'GEMINI_API_KEY is not set' });
  const out = [];
  for (const model of ['gemini-2.5-flash', 'gemini-flash-latest', 'gemini-2.0-flash']) {
    try {
      const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent', { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Reply with the single word OK.' }] }], generationConfig: { maxOutputTokens: 20 } }) });
      const j = await r.json().catch(() => ({}));
      if (r.ok) return res.status(200).json({ ok: true, model, reply: String(((j.candidates || [])[0] || {}).content ? j.candidates[0].content.parts.map(p => p.text || '').join('') : '').slice(0, 40), tried: out });
      out.push({ model, status: r.status, error: String(j && j.error && j.error.message || '').slice(0, 160) });
      if (r.status === 400 || r.status === 401 || r.status === 403) break;
    } catch (e) { out.push({ model, error: String(e.message).slice(0, 120) }); }
  }
  return res.status(200).json({ ok: false, tried: out });
};
