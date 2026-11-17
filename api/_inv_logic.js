'use strict';
// AI invoice: cleaning of the AI answer, server-side checks (GSTIN, line maths, totals) and the accuracy scorer.
// Everything here is plain arithmetic: no AI is used to judge another AI.
const A36 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const BUYER = { name: 'REUDE Technologies Private Limited', gstin: '33PQRST5678K1Z9' };
const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const num = (x) => { if (x == null || x === '') return null; if (typeof x === 'number') return Number.isFinite(x) ? x : null; const s = String(x).replace(/[^0-9.\-]/g, ''); const n = parseFloat(s); return Number.isFinite(n) ? n : null; };
const str = (x) => { if (x == null) return null; const s = String(x).replace(/\s+/g, ' ').trim(); return s && !/^(null|n\/a|na|none|-|—)$/i.test(s) ? s : null; };
const isoDate = (x) => {
  const s = str(x); if (!s) return null;
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/); if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/); if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  const d = new Date(s + ' UTC'); return isNaN(d) ? s : d.toISOString().slice(0, 10);
};
const gstinOf = (x) => { const s = str(x); return s ? s.replace(/[^A-Za-z0-9]/g, '').toUpperCase() : null; };

// GSTIN: 15 characters, last one is a check character (mod-36)
function gstinStatus(g) {
  if (!g) return 'missing';
  if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(g)) return 'format';
  let s = 0; for (let i = 0; i < 14; i++) { const v = A36.indexOf(g[i]) * (i % 2 ? 2 : 1); s += Math.floor(v / 36) + (v % 36); }
  return A36[(36 - (s % 36)) % 36] === g[14] ? 'ok' : 'check';
}

// ---- turn the raw AI answer (any key style) into one fixed shape
function clean(raw) {
  raw = raw || {}; const v = raw.vendor || raw.seller || {}, b = raw.buyer || raw.bill_to || {};
  const pick = (...k) => { for (const x of k) if (raw[x] != null) return raw[x]; return null; };
  const items = (Array.isArray(raw.items) ? raw.items : Array.isArray(raw.lines) ? raw.lines : []).map((it) => ({
    description: str(it.description || it.desc || it.name) || '', qty: num(it.qty != null ? it.qty : it.quantity), rate: num(it.rate != null ? it.rate : it.unit_price != null ? it.unit_price : it.unitPrice),
    amount: num(it.amount != null ? it.amount : it.taxable_value != null ? it.taxable_value : it.line_total), gstPct: num(it.gst_pct != null ? it.gst_pct : it.gstPct != null ? it.gstPct : it.gst), tax: num(it.tax != null ? it.tax : it.gst_amount) }));
  return {
    vendor: { name: str(v.name || raw.vendor_name || raw.seller_name), gstin: gstinOf(v.gstin || raw.vendor_gstin || raw.seller_gstin), address: str(v.address), phone: str(v.phone), email: str(v.email), website: str(v.website) },
    buyer: { name: str(b.name || raw.buyer_name), gstin: gstinOf(b.gstin || raw.buyer_gstin) },
    invoiceNo: str(pick('invoice_no', 'invoiceNo', 'invoice_number')), invoiceDate: isoDate(pick('invoice_date', 'invoiceDate', 'date')), dueDate: isoDate(pick('due_date', 'dueDate')), poRef: str(pick('po_ref', 'poRef', 'po_number', 'po')),
    currency: str(raw.currency) || 'INR', items, subtotal: num(pick('subtotal', 'sub_total')), totalTax: num(pick('total_tax', 'totalTax', 'tax_total')), grandTotal: num(pick('grand_total', 'grandTotal', 'total')),
    unclear: Array.isArray(raw.unclear) ? raw.unclear.map(String).slice(0, 30) : [],
  };
}

// ---- checks. level: block (cannot confirm; some can be waived with a reason), warn, info
function validate(d, o = {}) {
  const out = [], add = (level, code, text, waivable = false) => out.push({ level, code, text, waivable });
  const buyer = o.buyer || BUYER, inr = (n) => 'Rs ' + Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (!d.invoiceNo) add('block', 'NO_NUMBER', 'Invoice number is missing.');
  if (!d.invoiceDate) add('block', 'NO_DATE', 'Invoice date is missing.');
  if (!d.vendor.name) add('block', 'NO_VENDOR', 'Vendor name is missing.');
  if (d.grandTotal == null) add('block', 'NO_TOTAL', 'Grand total is missing.');
  if (!d.items.length) add('block', 'NO_ITEMS', 'No item lines were found.');
  const gs = gstinStatus(d.vendor.gstin);
  if (gs === 'missing') add('warn', 'GSTIN_MISSING', 'Vendor GSTIN is not on the invoice.');
  else if (gs === 'format') add('block', 'GSTIN_FORMAT', `Vendor GSTIN ${d.vendor.gstin} is not in the correct 15-character format.`);
  else if (gs === 'check') add('block', 'GSTIN_CHECK', `Vendor GSTIN ${d.vendor.gstin} fails the check character test (probably a typing or reading mistake).`);
  if (d.buyer.gstin && d.buyer.gstin !== buyer.gstin) add('warn', 'BUYER_GSTIN', `Bill-to GSTIN ${d.buyer.gstin} is not REUDE's (${buyer.gstin}).`);
  else if (d.buyer.name && !/reude/i.test(d.buyer.name)) add('warn', 'BUYER_NAME', `This bill is addressed to "${d.buyer.name}", not REUDE (it may be a staff-paid bill).`);
  let sum = 0, tax = 0, lineBad = 0;
  d.items.forEach((it, i) => {
    const n = i + 1;
    if (it.qty == null || it.rate == null || it.amount == null) { add('warn', 'LINE_INCOMPLETE', `Item ${n}: quantity, rate or amount could not be read.`); }
    else { const diff = Math.abs(it.qty * it.rate - it.amount); if (diff > Math.max(0.05, Math.abs(it.amount) * 0.001)) { lineBad++; add('block', 'LINE_MATHS', `Item ${n}: ${it.qty} x ${it.rate} = ${r2(it.qty * it.rate)}, but the invoice shows ${it.amount}.`, true); } }
    if (it.amount != null && it.gstPct != null && it.tax != null) { const exp = it.amount * it.gstPct / 100; if (Math.abs(exp - it.tax) > 0.06) add('warn', 'LINE_TAX', `Item ${n}: ${it.gstPct}% of ${it.amount} is ${r2(exp)}, but the tax shown is ${it.tax}.`); }
    sum += it.amount || 0; tax += it.tax || 0;
  });
  if (d.items.length) {
    if (d.subtotal != null && Math.abs(sum - d.subtotal) > 0.05) add('block', 'SUBTOTAL', `Items add up to ${inr(sum)}, but the subtotal is ${inr(d.subtotal)} (difference ${inr(Math.abs(sum - d.subtotal))}).`, true);
    if (d.totalTax != null && Math.abs(tax - d.totalTax) > 0.05) add('block', 'TAX_TOTAL', `Line taxes add up to ${inr(tax)}, but total tax is ${inr(d.totalTax)} (difference ${inr(Math.abs(tax - d.totalTax))}).`, true);
  }
  if (d.subtotal != null && d.totalTax != null && d.grandTotal != null) {
    const calc = r2(d.subtotal + d.totalTax); if (Math.abs(calc - d.grandTotal) > 0.05) add('block', 'GRAND_TOTAL', `Grand total ${inr(d.grandTotal)} does not match subtotal + tax = ${inr(calc)} (difference ${inr(Math.abs(calc - d.grandTotal))}).`, true);
  }
  if (d.unclear && d.unclear.length) add('warn', 'UNCLEAR', 'The AI was not sure about: ' + d.unclear.join(', ') + '. Please check these fields.');
  return out;
}

// ---- accuracy scorer: compares one AI reading with the correct values, field by field
const norm = (s) => String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]+/g, '');
function lev(a, b) { const m = a.length, n = b.length; if (!m) return n; if (!n) return m; let p = Array.from({ length: n + 1 }, (_, j) => j); for (let i = 1; i <= m; i++) { const c = [i]; for (let j = 1; j <= n; j++) c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); p = c; } return p[n]; }
const sim = (a, b) => { a = norm(a); b = norm(b); if (!a && !b) return 1; return 1 - lev(a, b) / Math.max(a.length, b.length, 1); };
function score(got, exp) {
  const rows = []; const field = (name, ok, want, have, critical) => rows.push({ name, ok: !!ok, want, have, critical: !!critical });
  const txt = (name, w, h, crit, min = 1) => field(name, w == null ? h == null : h != null && (min === 1 ? norm(w) === norm(h) : sim(w, h) >= min), w, h, crit);
  txt('vendor name', exp.vendor.name, got.vendor.name, true, 0.9); txt('vendor GSTIN', exp.vendor.gstin, got.vendor.gstin, true);
  txt('invoice number', exp.invoiceNo, got.invoiceNo, true); txt('invoice date', exp.invoiceDate, got.invoiceDate, true); txt('due date', exp.dueDate, got.dueDate);
  txt('PO reference', exp.poRef, got.poRef); txt('bill-to GSTIN', exp.buyer.gstin, got.buyer.gstin);
  for (const k of ['address', 'phone', 'email', 'website']) txt('vendor ' + k, exp.vendor[k], got.vendor[k], false, k === 'address' ? 0.9 : 1);
  for (const [k, label] of [['subtotal', 'subtotal'], ['totalTax', 'total tax'], ['grandTotal', 'grand total']]) field(label, exp[k] != null && got[k] != null && Math.abs(exp[k] - got[k]) < 0.006, exp[k], got[k], true);
  field('number of items', exp.items.length === got.items.length, exp.items.length, got.items.length, true);
  exp.items.forEach((e, i) => {
    const g = got.items[i] || {}, n = i + 1, nm = (k) => e[k] != null && g[k] != null && Math.abs(e[k] - g[k]) < 0.006;
    field(`item ${n} description`, g.description != null && sim(e.description, g.description) >= 0.88, e.description, g.description);
    field(`item ${n} qty`, nm('qty'), e.qty, g.qty); field(`item ${n} rate`, nm('rate'), e.rate, g.rate); field(`item ${n} amount`, nm('amount'), e.amount, g.amount);
    field(`item ${n} GST %`, nm('gstPct'), e.gstPct, g.gstPct); field(`item ${n} tax`, nm('tax'), e.tax, g.tax);
  });
  const ok = rows.filter((r) => r.ok).length, crit = rows.filter((r) => r.critical), critOk = crit.filter((r) => r.ok).length;
  return { fields: rows.length, correct: ok, accuracy: +(100 * ok / rows.length).toFixed(1), criticalFields: crit.length, criticalCorrect: critOk, criticalAccuracy: +(100 * critOk / crit.length).toFixed(1), wrong: rows.filter((r) => !r.ok).map((r) => ({ field: r.name, correct: r.want, read: r.have })) };
}

module.exports = { BUYER, num, str, r2, clean, validate, score, gstinStatus, sim, norm };
