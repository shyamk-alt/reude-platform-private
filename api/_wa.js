'use strict';
// Automatic WhatsApp through the WhatsApp Cloud API. Works only when WHATSAPP_TOKEN and WHATSAPP_PHONE_ID are set in Vercel.
// Without them the app still has the green wa.me buttons (no API needed).
const S = require('./_stages.js');
const configured = () => !!(process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_ID);

async function sendWA(to, text) {
  if (!configured()) return { ok: false, configured: false, error: 'WhatsApp API is not connected' };
  const num = S.waNumber(to); if (!num) return { ok: false, configured: true, error: 'The phone number is not valid' };
  const tpl = process.env.WHATSAPP_TEMPLATE; // optional approved template with ONE body variable {{1}}
  const body = tpl
    ? { messaging_product: 'whatsapp', to: num, type: 'template', template: { name: tpl, language: { code: process.env.WHATSAPP_LANG || 'en' }, components: [{ type: 'body', parameters: [{ type: 'text', text: String(text).replace(/\s+/g, ' ').slice(0, 1000) }] }] } }
    : { messaging_product: 'whatsapp', to: num, type: 'text', text: { preview_url: true, body: String(text).slice(0, 3800) } };
  try {
    const r = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(process.env.WHATSAPP_PHONE_ID)}/messages`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + process.env.WHATSAPP_TOKEN }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) });
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.messages) return { ok: true, configured: true, id: j.messages[0] && j.messages[0].id };
    return { ok: false, configured: true, error: String((j.error && (j.error.error_user_msg || j.error.message)) || ('WhatsApp error ' + r.status)).slice(0, 260) };
  } catch (e) { return { ok: false, configured: true, error: 'Could not reach WhatsApp' }; }
}
module.exports = { sendWA, configured };
