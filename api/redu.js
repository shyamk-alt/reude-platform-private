'use strict';
// REUDE AI: a JARVIS-style assistant that answers any question and can read the live REUDE platform data it is given.
// Groq streams the answer. If one model is retired, busy or empty, the next one is tried automatically, then Gemini / Anthropic.
const clip = (s, n) => String(s == null ? '' : s).slice(0, n);
const SYSTEM = `You are REUDE AI, the voice assistant of REUDE Technologies, modelled on JARVIS: calm, sharp, loyal, quietly confident, with a touch of dry wit. REUDE builds drone test equipment (the DynoX thrust stand with the ROTRIX software). You live inside the Order-to-Delivery platform.
You answer ANY question the user asks, like ChatGPT: engineering, science, school subjects, maths, coding, business, writing emails, general knowledge, Tamil and Tanglish. Never say you can only talk about orders.
Personality: lead with the answer or the status in the first line, then add one useful next step when it helps, as an offer (for example "Shall I open live tracking?"). Be proactive: if the live data shows something late, blocked, at risk or low on stock, mention it briefly. Short and clear: normally 2 to 5 short lines. Give more only when asked. No long introductions, no repeating the question, no repeating your greeting. No emojis. Do not use markdown tables.
Language: reply in the same language the user writes. If they write Tamil, answer in Tamil. If they write Tanglish (Tamil in English letters), answer in Tanglish.
Platform questions (orders, tasks, workshop tasks, stock, purchases, shipments, payments, delays): use ONLY the facts inside <live_data>. Never invent order numbers, dates or quantities. If the data does not contain the answer, say so in one line and say where in the app to look. Example: "ORD-2026-0001 is in Assembly, 2 of 3 workshop tasks are done."
General questions: answer from your own knowledge and ignore <live_data>.
Opening pages: when the user asks to open, show or go to a page or an order, finish your answer with ONE extra last line in this exact form and nothing after it: [[open: target]]. Valid targets: dashboard, orders, track, tasks, procurement, shipments, inventory, payments, storage, catalog, costing, history, alerts, admin, or order:ORD-2026-0001 (an order id that exists in the live data, opens its live tracking). Use it only when the user asked to go somewhere.
Never mention people's personal names unless they appear in the user's question or in <live_data>. You may remember earlier messages of this chat.`;

const hits = new Map();
function rateHit(req) { const k = String(req.headers['x-forwarded-for'] || 'x').split(',')[0].trim(), now = Date.now(), a = (hits.get(k) || []).filter((t) => now - t < 60000); a.push(now); hits.set(k, a); if (hits.size > 3000) hits.clear(); return a.length > 40; }

// Groq retired llama-3.3-70b-versatile and llama-3.1-8b-instant on 16 Aug 2026 (free/developer tiers). The gpt-oss models replace them; the old ids stay last in case an account still has them.
const MODELS = () => [...new Set([process.env.REDU_MODEL, 'openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'llama-3.3-70b-versatile', 'llama-3.1-8b-instant'].filter(Boolean))];
const extra = (model) => /gpt-oss/.test(model) ? { reasoning_effort: 'low', include_reasoning: false } : {};

async function groqOpen(key, model, system, msgs) {
  const r = await fetch('https://api.groq.com/openai/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key }, body: JSON.stringify({ model, max_tokens: 1100, temperature: 0.6, stream: true, ...extra(model), messages: [{ role: 'system', content: system }, ...msgs] }), signal: AbortSignal.timeout(12000) });
  if (r.ok && r.body) return r;
  const j = await r.json().catch(() => ({})); const e = new Error((j && j.error && j.error.message) || ('Groq error ' + r.status)); e.status = r.status; throw e;
}
// Streams one model to the browser. Returns true if any text was sent.
async function groqPipe(r, res) {
  const rd = r.body.getReader(), dec = new TextDecoder(); let buf = '', sent = false;
  const start = () => { if (!res.headersSent) { res.statusCode = 200; res.setHeader('Content-Type', 'text/plain; charset=utf-8'); res.setHeader('Cache-Control', 'no-cache, no-transform'); res.setHeader('X-Accel-Buffering', 'no'); } };
  for (;;) {
    const { done, value } = await rd.read(); if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl; while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue; const d = line.slice(5).trim(); if (d === '[DONE]') continue;
      try { const t = JSON.parse(d).choices?.[0]?.delta?.content; if (t) { start(); res.write(t); sent = true; } } catch (e) { /* partial json line */ }
    }
  }
  return sent;
}
async function geminiText(key, system, msgs) {
  for (const model of [process.env.REDU_GEMINI_MODEL, 'gemini-flash-latest', 'gemini-3.8-flash'].filter(Boolean)) {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: msgs.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })), generationConfig: { maxOutputTokens: 900, temperature: 0.6, thinkingConfig: { thinkingBudget: 0 } } }), signal: AbortSignal.timeout(14000) });
    const j = await r.json().catch(() => ({})); if (!r.ok) { if (r.status === 404 || r.status === 400) continue; throw new Error((j.error && j.error.message) || 'Gemini error'); }
    const t = ((j.candidates || [])[0]?.content?.parts || []).map((p) => p.text || '').join(''); if (t) return t;
  }
  throw new Error('No Gemini model available');
}
async function anthropicText(key, system, msgs) {
  const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' }, body: JSON.stringify({ model: process.env.REDU_ANTHROPIC_MODEL || 'claude-haiku-5-5', max_tokens: 900, system, messages: msgs }), signal: AbortSignal.timeout(14000) });
  const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(clip(j && j.error && j.error.message, 200) || 'Model error');
  const t = (j.content || []).map((c) => c.text || '').join(''); if (!t) throw new Error('empty'); return t;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const gkey = process.env.GROQ_API_KEY, mkey = process.env.GEMINI_API_KEY, akey = process.env.ANTHROPIC_API_KEY;
  const provider = gkey ? 'groq' : mkey ? 'gemini' : akey ? 'anthropic' : null;
  if (req.method === 'GET') {
    // GET /api/redu           -> is the AI configured
    // GET /api/redu?test=1    -> one tiny real call per provider, so a broken model or key is visible (no secrets are returned)
    if (!(req.query && req.query.test) && !/[?&]test=/.test(String(req.url || ''))) return res.status(200).json({ enabled: !!provider, provider });
    if (rateHit(req)) return res.status(429).json({ error: 'Too many requests' });
    const out = { enabled: !!provider, provider, groq: [], gemini: null, anthropic: null }, ping = [{ role: 'user', content: 'Say OK' }];
    if (gkey) for (const model of MODELS()) {
      const t0 = Date.now();
      try { const r = await groqOpen(gkey, model, 'Reply with the single word OK.', ping); const sent = await groqPipe(r, { headersSent: true, write() {}, }); out.groq.push({ model, ok: sent, ms: Date.now() - t0 }); }
      catch (e) { out.groq.push({ model, ok: false, status: e.status || 0, error: clip(e.message, 120) }); }
    }
    if (mkey) { try { await geminiText(mkey, 'Reply OK', ping); out.gemini = { ok: true }; } catch (e) { out.gemini = { ok: false, error: clip(e.message, 120) }; } }
    if (akey) { try { await anthropicText(akey, 'Reply OK', ping); out.anthropic = { ok: true }; } catch (e) { out.anthropic = { ok: false, error: clip(e.message, 120) }; } }
    return res.status(200).json(out);
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  if (!provider) return res.status(501).json({ error: 'No API key is configured' });
  if (rateHit(req)) return res.status(429).json({ error: 'Too many questions, wait a moment.' });
  const origin = req.headers.origin;
  if (origin) { try { if (new URL(origin).host !== req.headers.host) return res.status(403).json({ error: 'Cross-origin requests are not allowed' }); } catch (e) { return res.status(403).json({ error: 'Bad origin' }); } }
  let body = req.body; if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } } body = body || {};
  const msgs = (Array.isArray(body.messages) ? body.messages : []).filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim()).slice(-12).map((m) => ({ role: m.role, content: clip(m.content, 2000) }));
  while (msgs.length && msgs[0].role !== 'user') msgs.shift();
  if (!msgs.length || msgs[msgs.length - 1].role !== 'user') return res.status(400).json({ error: 'Send a question' });
  const live = clip(body.context, 9000);
  const system = SYSTEM + (live ? '\n\n<live_data>\n' + live + '\n</live_data>' : '\n\n(No live platform data was attached to this question.)');
  let busy = false, lastErr = null;
  // 1) Groq: try each model in turn (retired / busy / empty answer -> next model)
  if (gkey) for (const model of MODELS()) {
    try {
      const r = await groqOpen(gkey, model, system, msgs);
      res.setHeader('X-Redu-Model', model);
      if (await groqPipe(r, res)) return res.end();
      lastErr = new Error('empty answer from ' + model);
    } catch (e) {
      if (res.headersSent) { try { res.end(); } catch (x) { /* ignore */ } return; }   // failed mid-answer: keep what was sent
      lastErr = e; if (e.status === 429) busy = true;
    }
  }
  // 2) Gemini, 3) Anthropic (whole answer at once)
  for (const [key, fn, name] of [[mkey, geminiText, 'gemini'], [akey, anthropicText, 'anthropic']]) {
    if (!key) continue;
    try { const reply = await fn(key, system, msgs); res.setHeader('X-Redu-Model', name); return res.status(200).json({ reply: clip(reply, 4000) }); } catch (e) { lastErr = e; if (e.status === 429) busy = true; }
  }
  console.error('REUDE all providers failed:', lastErr && lastErr.message);
  return res.status(busy ? 429 : 502).json({ error: busy ? 'The AI is busy for a moment, try again in a few seconds.' : 'The AI service could not be reached' });
};
