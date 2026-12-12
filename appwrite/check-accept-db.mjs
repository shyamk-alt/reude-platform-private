// appwrite/check-accept-db.mjs - proves the orders collection stores who accepted an order, and that an undo
// (empty text) reads back as empty and not as "never saved". Uses a throw-away document that is deleted at the end,
// so no real order is touched.   Needs: APPWRITE_ENDPOINT, APPWRITE_PROJECT_ID, APPWRITE_API_KEY, APPWRITE_DATABASE_ID
const E = process.env.APPWRITE_ENDPOINT.replace(/\/+$/, ''), P = process.env.APPWRITE_PROJECT_ID, K = process.env.APPWRITE_API_KEY, DB = process.env.APPWRITE_DATABASE_ID || 'reude_db';
const ID = 'zz_accept_probe';
const api = async (m, p, b) => { const r = await fetch(E + p, { method: m, headers: { 'X-Appwrite-Project': P, 'X-Appwrite-Key': K, 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); return { ok: r.ok, status: r.status, d: await r.json().catch(() => ({})) }; };
let bad = 0; const check = (ok, msg, x) => { console.log((ok ? '  PASS  ' : '  FAIL  ') + msg + (ok ? '' : '  -> ' + JSON.stringify(x))); if (!ok) bad++; };
const base = `/databases/${DB}/collections/orders/documents`;
await api('DELETE', `${base}/${ID}`);
const c = await api('POST', base, { documentId: ID, data: { orderId: ID, customer: 'probe', product: 'probe', status: 'placed', amount: 0, date: '2026-12-12', trackingId: ID } });
check(c.ok, 'probe document created', c);
try {
  const at = new Date().toISOString();
  const u1 = await api('PATCH', `${base}/${ID}`, { data: { accepted_by_name: 'Shyam K', accepted_by_id: 'u-admin', accepted_at: at } });
  check(u1.ok, 'accepted_by_name, accepted_by_id and accepted_at can be written', u1);
  const g1 = await api('GET', `${base}/${ID}`);
  check(g1.d.accepted_by_name === 'Shyam K' && g1.d.accepted_by_id === 'u-admin' && g1.d.accepted_at === at, 'they read back the same', g1.d);
  const u2 = await api('PATCH', `${base}/${ID}`, { data: { accepted_by_name: '', accepted_by_id: '', accepted_at: '' } });
  check(u2.ok, 'undo (empty values) can be written', u2);
  const g2 = await api('GET', `${base}/${ID}`);
  check(g2.d.accepted_at === '' && g2.d.accepted_by_name === '' && g2.d.accepted_by_id === '', 'undo reads back as empty text, not as "never saved"', g2.d);
} finally {
  const d = await api('DELETE', `${base}/${ID}`); check(d.ok, 'probe document deleted', d);
}
console.log(bad ? `\nACCEPT DB: ${bad} check(s) failed.` : '\nACCEPT DB OK');
process.exit(bad ? 1 : 0);
