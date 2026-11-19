'use strict';
// Reads an invoice (photo / PNG / JPG / PDF) with a vision AI and returns plain JSON. The key stays on the server.
// Order: Gemini (reads PDFs too), then Groq vision. A model that is gone, busy or answers badly is skipped automatically.
const PROMPT = `You are reading ONE Indian GST tax invoice (it may be a skewed phone photo). Return ONLY a JSON object, no text around it.
Copy every value EXACTLY as printed. Do NOT correct, round, recalculate or guess. If a value is not printed, use null.
Shape:
{"vendor":{"name":str,"gstin":str,"address":str,"phone":str,"email":str,"website":str},
 "buyer":{"name":str,"gstin":str},
 "invoice_no":str,"invoice_date":"YYYY-MM-DD","due_date":"YYYY-MM-DD","po_ref":str,"currency":"INR",
 "items":[{"description":str,"qty":number,"rate":number,"amount":number,"gst_pct":number,"tax":number}],
 "subtotal":number,"total_tax":number,"grand_total":number,
 "unclear":[names of fields you could not read clearly]}
Rules: "vendor" is the seller who issued the invoice (top of the page); "buyer" is the Bill To party. GSTIN: uppercase, no spaces. Dates as YYYY-MM-DD. Numbers: digits and a decimal point only (no commas, no Rs). One entry in "items" per table row, in the same order, description as printed (even if cut off). "amount" is the line amount before tax and "tax" is the tax of that line. Use the printed Subtotal, Total tax and Grand total as they are, even if they look wrong. Put into "unclear" only the fields you truly could not read.`;

const j = async (r) => r.json().catch(() => ({}));
const parseJSON = (t) => { t = String(t || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim(); const a = t.indexOf('{'), b = t.lastIndexOf('}'); if (a < 0 || b < a) throw new Error('no JSON in the answer'); return JSON.parse(t.slice(a, b + 1)); };

let cache = { at: 0, gemini: [], groq: [] };
async function models(gkey, qkey) {
  if (Date.now() - cache.at < 600000 && (cache.gemini.length || cache.groq.length)) return cache;
  const out = { at: Date.now(), gemini: [], groq: [] };
  if (gkey) { try { const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': gkey }, signal: AbortSignal.timeout(8000) }); const d = await j(r); out.gemini = (d.models || []).filter((m) => (m.supportedGenerationMethods || []).includes('generateContent')).map((m) => String(m.name).replace(/^models\//, '')); } catch (e) { /* keep empty */ } }
  if (qkey) { try { const r = await fetch('https://api.groq.com/openai/v1/models', { headers: { authorization: 'Bearer ' + qkey }, signal: AbortSignal.timeout(8000) }); const d = await j(r); out.groq = (d.data || []).map((m) => m.id); } catch (e) { /* keep empty */ } }
  cache = out; return out;
}
// Measured on the live key (Nov 2026): gemini-3.1-flash-lite reads an invoice in 3-6 s. gemini-3.5-flash is correct but takes ~22 s.
// gemini-3.7/3.8-flash and gemini-flash-latest time out, gemini-2.5-* is closed to new keys, gemini-3.5-flash-lite rejects the request. So: fast one first, slow ones last.
const FAST = ['gemini-3.1-flash-lite'], SLOW = ['gemini-3.5-flash', 'gemini-3-flash-preview'];
function geminiOrder(list) {
  const pre = [process.env.INVOICE_AI_MODEL].filter((n) => n && /^gemini/.test(n)), has = (n) => !list.length || list.includes(n);
  return { fast: [...new Set([...pre, ...FAST.filter(has)])], slow: SLOW.filter((n) => has(n) && !pre.includes(n)) };
}
function groqOrder(list) {
  const pre = [process.env.INVOICE_AI_MODEL].filter((n) => n && !/^gemini/.test(n));
  const vis = list.filter((n) => /qwen3\.[5-9]|qwen.*vl|llama-4|maverick|scout|vision/i.test(n) && !/whisper|guard|tts|embed|safeguard|orpheus/i.test(n));
  return [...new Set([...pre, ...vis])].slice(0, 2);
}

async function gemini(key, model, buf, mime, ms = 24000, thinkOff = true) {
  const body = { contents: [{ role: 'user', parts: [{ text: PROMPT }, { inlineData: { mimeType: mime, data: buf.toString('base64') } }] }], generationConfig: { temperature: 0, responseMimeType: 'application/json', maxOutputTokens: 8192, ...(thinkOff ? { thinkingConfig: { thinkingBudget: 0 } } : {}) } };
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify(body), signal: AbortSignal.timeout(ms) });
  const d = await j(r);
  if (!r.ok) { const m = (d.error && d.error.message) || ('Gemini ' + r.status); if (thinkOff && r.status === 400 && /think/i.test(m)) return gemini(key, model, buf, mime, ms, false); const e = new Error(m); e.status = r.status; throw e; }
  const t = ((d.candidates || [])[0]?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('');
  return parseJSON(t);
}
async function groqVision(key, model, buf, mime, ms = 24000) {
  const r = await fetch('https://api.groq.com/openai/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(ms),
    body: JSON.stringify({ model, temperature: 0, max_tokens: 3500, response_format: { type: 'json_object' }, messages: [{ role: 'user', content: [{ type: 'text', text: PROMPT }, { type: 'image_url', image_url: { url: `data:${mime};base64,${buf.toString('base64')}` } }] }] }) });
  const d = await j(r);
  if (!r.ok) { const e = new Error((d.error && d.error.message) || ('Groq ' + r.status)); e.status = r.status; throw e; }
  return parseJSON(d.choices?.[0]?.message?.content);
}

// provider: 'gemini' | 'groq' | undefined (= all, fast Gemini first). only = one exact model (used by the self-test).
async function extract(buf, mime, provider, only) {
  const gkey = process.env.GEMINI_API_KEY, qkey = process.env.GROQ_API_KEY, t0 = Date.now(), tried = [], BUDGET = 26000;
  if (!gkey && !qkey) { const e = new Error('No AI key is configured on the server.'); e.status = 501; throw e; }
  const m = await models(gkey, qkey), want = provider || process.env.INVOICE_AI_PROVIDER || '';
  const jobs = [], G = (n, cap) => jobs.push(['gemini', n, (ms) => gemini(gkey, n, buf, mime, ms), cap]), Q = (n, cap) => jobs.push(['groq', n, (ms) => groqVision(qkey, n, buf, mime, ms), cap]);
  if (only) { const n = String(only).replace(/[^\w.\/\-]/g, ''); if (/^gemini/.test(n)) G(n, BUDGET); else Q(n, BUDGET); }
  else {
    const go = geminiOrder(m.gemini), useG = gkey && want !== 'groq', useQ = qkey && want !== 'gemini' && mime !== 'application/pdf';
    if (useG) go.fast.forEach((n) => G(n, 13000));
    if (useQ) groqOrder(m.groq).forEach((n) => Q(n, 12000));
    if (useG) go.slow.forEach((n) => G(n, BUDGET));
  }
  for (const [prov, model, run, cap] of jobs) {
    const left = BUDGET - (Date.now() - t0);
    if (left < 3000) { tried.push({ provider: prov, model, error: 'skipped (time)' }); continue; }
    const s = Date.now();
    try { const data = await run(Math.min(cap, left)); if (!data || typeof data !== 'object') throw new Error('empty answer'); return { data, provider: prov, model, ms: Date.now() - s, tried }; }
    catch (e) { tried.push({ provider: prov, model, error: String(e.message).slice(0, 300), status: e.status || 0, ms: Date.now() - s }); }
  }
  const e = new Error('No AI model could read this invoice: ' + tried.map((x) => `${x.provider}/${x.model}: ${x.error}`).join(' | ').slice(0, 500)); e.status = 502; e.tried = tried; throw e;
}
module.exports = { extract, models, PROMPT };
