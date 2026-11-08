'use strict';
// REDU AI: a general assistant (like ChatGPT) that can also read the live REUDE platform data it is given.
// Groq (llama-3.3-70b-versatile) streams the answer word by word. Gemini / Anthropic are quiet fallbacks if no Groq key exists.
const clip = (s, n) => String(s == null ? '' : s).slice(0, n);
const SYSTEM = `You are REDU AI, the assistant inside the REUDE Technologies Order-to-Delivery platform. REUDE builds drone test equipment (the DynoX thrust stand with the ROTRIX software).
You answer ANY question the user asks, like ChatGPT: engineering, science, school subjects, maths, coding, business, writing emails, general knowledge, Tamil and Tanglish. Never say you can only talk about orders.
Style: simple English, short and clear, like talking to a fellow engineer. Use short paragraphs or a few bullets. Give a small example or number when it helps. No long introductions, no repeating the question, no repeating your greeting.
Language: reply in the same language the user writes. If they write Tamil, answer in Tamil. If they write Tanglish (Tamil in English letters), answer in Tanglish.
Platform questions (orders, tasks, workshop tasks, stock, purchases, shipments, payments, delays): use ONLY the facts inside <live_data>. Never invent order numbers, dates or quantities. If the data does not contain the answer, say so in one line and say where in the app to look. Example: "ORD-2026-0001 is in Assembly, 2 of 3 workshop tasks are done."
General questions: answer from your own knowledge and ignore <live_data>.
Never mention people's personal names unless they appear in the user's question or in <live_data>. You may remember earlier messages of this chat.`;

const hits = new Map();
function rateHit(req) { const k = String(req.headers['x-forwarded-for'] || 'x').split(',')[0].trim(), now = Date.now(), a = (hits.get(k) || []).filter((t) => now - t < 60000); a.push(now); hits.set(k, a); if (hits.size > 3000) hits.clear(); return a.length > 30; }

const MODELS = () => [process.env.REDU_MODEL, 'llama-3.3-70b-versatile', 'llama-3.1-8b-instant'].filter(Boolean);
async function groqOpen(key, system, msgs) {            // open a streaming completion, trying the next model if one is gone
  let last = null;
  for (const model of MODELS()) {
    const r = await fetch('https://api.groq.com/openai/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key }, body: JSON.stringify({ model, max_tokens: 500, temperature: 0.7, stream: true, messages: [{ role: 'system', content: system }, ...msgs] }), signal: AbortSignal.timeout(15000) });
    if (r.ok && r.body) return { r, model };
    const j = await r.json().catch(() => ({})); const e = new Error((j && j.error && j.error.message) || ('Groq error ' + r.status)); e.status = r.status; last = e;
    if (r.status !== 404 && r.status !== 400) break;
  }
  throw last || new Error('No Groq model available');
}
async function geminiText(key, system, msgs) {
  for (const model of [process.env.REDU_MODEL, 'gemini-3.8-flash', 'gemini-flash-latest'].filter(Boolean)) {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: msgs.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })), generationConfig: { maxOutputTokens: 500, temperature: 0.7, thinkingConfig: { thinkingBudget: 0 } } }), signal: AbortSignal.timeout(14000) });
    const j = await r.json().catch(() => ({})); if (!r.ok) { if (r.status === 404) continue; throw new Error((j.error && j.error.message) || 'Gemini error'); }
    const t = ((j.candidates || [])[0]?.content?.parts || []).map((p) => p.text || '').join(''); if (t) return t;
  }
  throw new Error('No Gemini model available');
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const gkey = process.env.GROQ_API_KEY, mkey = process.env.GEMINI_API_KEY, akey = process.env.ANTHROPIC_API_KEY;
  const provider = gkey ? 'groq' : mkey ? 'gemini' : akey ? 'anthropic' : null;
  if (req.method === 'GET') return res.status(200).json({ enabled: !!provider, provider });
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  if (!provider) return res.status(501).json({ error: 'No API key is configured' });
  if (rateHit(req)) return res.status(429).json({ error: 'Too many questions, wait a moment.' });
  const origin = req.headers.origin;
  if (origin) { try { if (new URL(origin).host !== req.headers.host) return res.status(403).json({ error: 'Cross-origin requests are not allowed' }); } catch (e) { return res.status(403).json({ error: 'Bad origin' }); } }
  let body = req.body; if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } } body = body || {};
  const msgs = (Array.isArray(body.messages) ? body.messages : []).filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim()).slice(-10).map((m) => ({ role: m.role, content: clip(m.content, 2000) }));
  while (msgs.length && msgs[0].role !== 'user') msgs.shift();
  if (!msgs.length || msgs[msgs.length - 1].role !== 'user') return res.status(400).json({ error: 'Send a question' });
  const live = clip(body.context, 6500);
  const system = SYSTEM + (live ? '\n\n<live_data>\n' + live + '\n</live_data>' : '\n\n(No live platform data was attached to this question.)');
  try {
    if (provider === 'groq') {
      const { r } = await groqOpen(gkey, system, msgs);
      res.statusCode = 200; res.setHeader('Content-Type', 'text/plain; charset=utf-8'); res.setHeader('Cache-Control', 'no-cache, no-transform'); res.setHeader('X-Accel-Buffering', 'no');
      const rd = r.body.getReader(), dec = new TextDecoder(); let buf = '', sent = false;
      for (;;) {
        const { done, value } = await rd.read(); if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl; while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
          if (!line.startsWith('data:')) continue; const d = line.slice(5).trim(); if (d === '[DONE]') continue;
          try { const t = JSON.parse(d).choices?.[0]?.delta?.content; if (t) { res.write(t); sent = true; } } catch (e) { /* partial json line */ }
        }
      }
      if (!sent) res.write('…');
      return res.end();
    }
    let reply = '';
    if (provider === 'gemini') reply = await geminiText(mkey, system, msgs);
    else { const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': akey, 'anthropic-version': '2023-06-01' }, body: JSON.stringify({ model: process.env.REDU_MODEL || 'claude-haiku-5-5', max_tokens: 500, system, messages: msgs }), signal: AbortSignal.timeout(14000) }); const j = await r.json(); if (!r.ok) return res.status(502).json({ error: clip(j && j.error && j.error.message, 200) || 'Model error' }); reply = (j.content || []).map((c) => c.text || '').join(''); }
    return res.status(200).json({ reply: clip(reply, 4000) });
  } catch (e) {
    if (res.headersSent) { try { res.end(); } catch (x) { /* ignore */ } return; }
    return res.status(e.status === 429 ? 429 : 502).json({ error: e.status === 429 ? 'The AI is busy for a moment, try again in a few seconds.' : 'The AI service could not be reached' });
  }
};
