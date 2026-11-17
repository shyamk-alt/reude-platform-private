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
// newest "gemini-<ver>-flash" first, then the alias, then lite
function geminiOrder(list) {
  const pre = [process.env.INVOICE_AI_MODEL].filter(Boolean);
  const ver = (n) => { const m = n.match(/gemini-(\d+(?:\.\d+)?)-flash$/); return m ? parseFloat(m[1]) : -1; };
  const flash = list.filter((n) => ver(n) > 0).sort((a, b) => ver(b) - ver(a));
  const has = (n) => list.includes(n) ? [n] : [];
  return [...new Set([...pre, ...flash.slice(0, 1), ...has('gemini-2.5-flash'), 'gemini-flash-latest', ...has('gemini-2.5-flash-lite'), ...has('gemini-2.5-pro')])];
}
function groqOrder(list) {
  const pre = [process.env.INVOICE_AI_MODEL].filter(Boolean);
  const vis = list.filter((n) => /llama-4|maverick|scout|vision|qwen3\.[5-9]|qwen.*vl|gemma-?[34]/i.test(n) && !/whisper|guard|tts|embed/i.test(n));
  return [...new Set([...pre, ...vis])].slice(0, 4);
}

async function gemini(key, model, buf, mime, thinkOff = true) {
  const body = { contents: [{ role: 'user', parts: [{ text: PROMPT }, { inlineData: { mimeType: mime, data: buf.toString('base64') } }] }], generationConfig: { temperature: 0, responseMimeType: 'application/json', maxOutputTokens: 8192, ...(thinkOff ? { thinkingConfig: { thinkingBudget: 0 } } : {}) } };
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify(body), signal: AbortSignal.timeout(24000) });
  const d = await j(r);
  if (!r.ok) { const m = (d.error && d.error.message) || ('Gemini ' + r.status); if (thinkOff && r.status === 400 && /think/i.test(m)) return gemini(key, model, buf, mime, false); const e = new Error(m); e.status = r.status; throw e; }
  const t = ((d.candidates || [])[0]?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('');
  return parseJSON(t);
}
async function groqVision(key, model, buf, mime) {
  const r = await fetch('https://api.groq.com/openai/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(24000),
    body: JSON.stringify({ model, temperature: 0, max_tokens: 3500, response_format: { type: 'json_object' }, messages: [{ role: 'user', content: [{ type: 'text', text: PROMPT }, { type: 'image_url', image_url: { url: `data:${mime};base64,${buf.toString('base64')}` } }] }] }) });
  const d = await j(r);
  if (!r.ok) { const e = new Error((d.error && d.error.message) || ('Groq ' + r.status)); e.status = r.status; throw e; }
  return parseJSON(d.choices?.[0]?.message?.content);
}

// provider: 'gemini' | 'groq' | undefined (= both, Gemini first)
async function extract(buf, mime, provider, only) {
  const gkey = process.env.GEMINI_API_KEY, qkey = process.env.GROQ_API_KEY, t0 = Date.now(), tried = [];
  if (!gkey && !qkey) { const e = new Error('No AI key is configured on the server.'); e.status = 501; throw e; }
  const m = await models(gkey, qkey), want = provider || process.env.INVOICE_AI_PROVIDER || '';
  const jobs = [];
  if (only) { const n = String(only).replace(/[^\w.\/\-]/g, ''); if (m.gemini.includes(n) || /^gemini/.test(n)) jobs.push(['gemini', n, () => gemini(gkey, n, buf, mime)]); else jobs.push(['groq', n, () => groqVision(qkey, n, buf, mime)]); }
  else if (gkey && want !== 'groq') geminiOrder(m.gemini).slice(0, 5).forEach((n) => jobs.push(['gemini', n, () => gemini(gkey, n, buf, mime)]));
  if (!only && qkey && want !== 'gemini' && mime !== 'application/pdf') groqOrder(m.groq).forEach((n) => jobs.push(['groq', n, () => groqVision(qkey, n, buf, mime)]));
  for (const [prov, model, run] of jobs) {
    if (Date.now() - t0 > 19000) { tried.push({ provider: prov, model, error: 'skipped (time)' }); continue; }
    const s = Date.now();
    try { const data = await run(); if (!data || typeof data !== 'object') throw new Error('empty answer'); return { data, provider: prov, model, ms: Date.now() - s, tried }; }
    catch (e) { tried.push({ provider: prov, model, error: String(e.message).slice(0, 300), status: e.status || 0, ms: Date.now() - s }); }
  }
  const e = new Error('No AI model could read this invoice: ' + tried.map((x) => `${x.provider}/${x.model}: ${x.error}`).join(' | ').slice(0, 500)); e.status = 502; e.tried = tried; throw e;
}
module.exports = { extract, models, PROMPT };
