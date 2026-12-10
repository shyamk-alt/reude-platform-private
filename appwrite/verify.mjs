// appwrite/verify.mjs - read-only check that Appwrite is ready for the website. Changes nothing.
//   APPWRITE_ENDPOINT=... APPWRITE_PROJECT_ID=... APPWRITE_API_KEY=... [SITE_ORIGIN=https://reude-platform.vercel.app] node appwrite/verify.mjs
// Part 1 uses the server key and lists what is in Appwrite. Part 2 asks like the website does: no key, with the
// website's address in the Origin header. Exit code 1 means the Orders and Live tracking pages would still show Demo Mode.
const ENDPOINT = (process.env.APPWRITE_ENDPOINT || 'https://cloud.appwrite.io/v1').replace(/\/+$/, '');
const PROJECT = process.env.APPWRITE_PROJECT_ID, KEY = process.env.APPWRITE_API_KEY;
const DB = process.env.APPWRITE_DATABASE_ID || 'reude_db', BUCKET = process.env.APPWRITE_BUCKET_ID || 'team_files';
const SITE = process.env.SITE_ORIGIN || 'https://reude-platform.vercel.app';
if (!PROJECT || !KEY) { console.error('Set APPWRITE_PROJECT_ID and APPWRITE_API_KEY first.'); process.exit(1); }
const get = async (path, headers) => {
  const res = await fetch(ENDPOINT + path, { headers: { 'X-Appwrite-Project': PROJECT, ...headers } });
  return { ok: res.ok, status: res.status, acao: res.headers.get('access-control-allow-origin'), data: await res.json().catch(() => ({})) };
};
const asKey = (path) => get(path, { 'X-Appwrite-Key': KEY });
const asSite = (path) => get(path, { Origin: SITE });
const limit100 = '?' + new URLSearchParams({ 'queries[0]': JSON.stringify({ method: 'limit', values: [100] }) });
const blocked = (r) => r.status === 401 && /missing scope/i.test(JSON.stringify(r.data));
let bad = 0; const no = (m) => { bad++; console.error('  PROBLEM  ' + m); };

console.log('1. What is in Appwrite (project ' + PROJECT + ')');
const d = await asKey(`/databases/${DB}`); console.log('  database ' + DB + ': ' + (d.ok ? 'found, named "' + d.data.name + '"' : 'NOT FOUND (' + d.status + ')')); if (!d.ok) no('database ' + DB + ' is missing');
for (const col of ['orders', 'tasks', 'inventory', 'payments']) {
  const c = await asKey(`/databases/${DB}/collections/${col}`);
  const docs = await asKey(`/databases/${DB}/collections/${col}/documents${limit100}`);
  if (!c.ok && !blocked(c) || !docs.ok) { console.log('  collection ' + col + ': NOT FOUND (' + (docs.status) + ')'); no('collection ' + col + ' is missing'); continue; }
  console.log('  collection ' + col + ': ' + (c.ok ? (c.data.attributes || []).length + ' columns, ' : '') + (docs.data.total ?? '?') + ' documents');
  if (col === 'orders') {
    const rows = docs.data.documents || [];
    console.log('    orders: ' + rows.map((r) => r.orderId + ' ' + r.status).join(', '));
    console.log('    revenue: ' + rows.reduce((s, r) => s + (+r.amount || 0), 0));
    const perms = c.ok ? c.data.$permissions || [] : ['read("any")', 'create("any")', 'update("any")'];
    if (!c.ok) console.log('    (key cannot read collection settings: permissions not checked here, the website check below covers reading)');
    for (const p of ['read("any")', 'create("any")', 'update("any")']) if (!perms.includes(p)) no('orders collection permission ' + p + ' is missing (Live tracking needs it)');
  }
  if (col === 'inventory' && docs.data.total) console.log('    note: inventory still has documents (run the workflow with clear_inventory ticked)');
}
const b = await asKey(`/storage/buckets/${BUCKET}`); console.log('  bucket ' + BUCKET + ': ' + (b.ok ? 'found, named "' + b.data.name + '"' : blocked(b) ? 'not checked (key cannot read buckets)' : 'NOT FOUND (' + b.status + ')'));

console.log('2. Asking like the website does (no key, Origin ' + SITE + ')');
const o = await asSite(`/databases/${DB}/collections/orders/documents${limit100}`);
if (o.ok) console.log('  orders: readable by the website, ' + o.data.total + ' documents, Access-Control-Allow-Origin: ' + o.acao);
else {
  console.log('  orders: BLOCKED -> ' + o.status + ' ' + (o.data.message || ''));
  if (/origin|platform/i.test((o.data.message || '') + (o.data.type || ''))) no('the website address is not registered. Appwrite > Overview > Add platform > Web > hostname ' + new URL(SITE).hostname);
  else no('the website cannot read orders: ' + (o.data.message || o.status) + '. The orders collection needs read("any").');
}
if (o.ok && !(o.acao === SITE || o.acao === '*')) no('Appwrite did not allow the website address in CORS (Access-Control-Allow-Origin: ' + o.acao + '). Add the Web platform hostname ' + new URL(SITE).hostname);
if (o.ok && o.data.total < 6) no('orders has only ' + o.data.total + ' documents, expected the 6 demo orders');
const f = await asSite(`/storage/buckets/${BUCKET}/files`);
console.log('  team files bucket: ' + (f.ok ? 'readable by the website' : 'BLOCKED -> ' + f.status + ' ' + (f.data.message || '') + ' (only affects Team Storage)'));
console.log(bad ? '\nNOT READY: ' + bad + ' problem(s) above.' : '\nREADY: the website can read Appwrite, Demo Mode should be gone.');
process.exit(bad ? 1 : 0);
