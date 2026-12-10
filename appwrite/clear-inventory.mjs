// appwrite/clear-inventory.mjs - deletes EVERY document in the Appwrite "inventory" collection.
// The collection itself and its columns stay. Orders, payments, tasks and the rest are never touched.
//
//   APPWRITE_ENDPOINT=<endpoint> APPWRITE_PROJECT_ID=<project id> APPWRITE_API_KEY=<server key> node appwrite/clear-inventory.mjs
//
// Needs a server API key with the scopes documents.read and documents.write. Safe to run again.
const ENDPOINT = (process.env.APPWRITE_ENDPOINT || 'https://cloud.appwrite.io/v1').replace(/\/+$/, '');
const PROJECT = process.env.APPWRITE_PROJECT_ID, KEY = process.env.APPWRITE_API_KEY;
const DB = process.env.APPWRITE_DATABASE_ID || 'reude_db', COL = 'inventory';
if (!PROJECT || !KEY) { console.error('Set APPWRITE_PROJECT_ID and APPWRITE_API_KEY first.'); process.exit(1); }

async function api(method, path) {
  const res = await fetch(ENDPOINT + path, { method, headers: { 'X-Appwrite-Project': PROJECT, 'X-Appwrite-Key': KEY, 'Content-Type': 'application/json' } });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}
const page = '?' + new URLSearchParams({ 'queries[0]': JSON.stringify({ method: 'limit', values: [100] }) });
let deleted = 0;
for (;;) {
  const r = await api('GET', `/databases/${DB}/collections/${COL}/documents${page}`);
  if (r.status === 404) { console.log(`No "${COL}" collection in database ${DB}: nothing to delete.`); process.exit(0); }
  if (!r.ok) { console.error('FAILED reading the collection -> ' + r.status + ' ' + (r.data.message || '')); process.exit(1); }
  const docs = r.data.documents || [];
  if (!docs.length) break;
  for (const d of docs) {
    const x = await api('DELETE', `/databases/${DB}/collections/${COL}/documents/${encodeURIComponent(d.$id)}`);
    if (!x.ok && x.status !== 404) { console.error('FAILED deleting ' + d.$id + ' -> ' + x.status + ' ' + (x.data.message || '')); process.exit(1); }
    deleted++;
  }
}
console.log(`Done. Deleted ${deleted} document(s) from "${COL}". The collection and its columns are kept.`);
