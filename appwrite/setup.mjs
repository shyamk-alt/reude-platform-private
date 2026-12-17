// appwrite/setup.mjs - one-time setup of the REUDE database, collections and file bucket in Appwrite.
// Safe to run again and again: everything that already exists is reused, nothing is deleted or emptied.
//
//   APPWRITE_ENDPOINT=<endpoint> APPWRITE_PROJECT_ID=<project id> APPWRITE_API_KEY=<server key> node appwrite/setup.mjs
//
// Create the key in the Appwrite console: Overview > Integrations > API keys. Scopes needed:
// databases.read/write, collections.read/write, attributes.read/write, documents.read/write,
// buckets.read/write. Keep the key in GitHub Secrets (or on your computer); never in the repo or the website.
const ENDPOINT = (process.env.APPWRITE_ENDPOINT || 'https://cloud.appwrite.io/v1').replace(/\/+$/, '');
const PROJECT = process.env.APPWRITE_PROJECT_ID, KEY = process.env.APPWRITE_API_KEY;
const DB = process.env.APPWRITE_DATABASE_ID || 'reude_db', BUCKET = process.env.APPWRITE_BUCKET_ID || 'team_files';
if (!PROJECT || !KEY) { console.error('Set APPWRITE_PROJECT_ID and APPWRITE_API_KEY first (in GitHub: the secret APPWRITE_API_KEY must be a Repository secret).'); process.exit(1); }

const ANY = ['read("any")', 'create("any")', 'update("any")', 'delete("any")'];
async function api(method, path, body) {
  const res = await fetch(ENDPOINT + path, { method, headers: { 'X-Appwrite-Project': PROJECT, 'X-Appwrite-Key': KEY, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}
const text = (r) => String((r.data && (r.data.message || '')) || '') + ' ' + String((r.data && r.data.type) || '');
function hint(r) {
  const t = text(r).toLowerCase();
  if (/missing scope/.test(t)) return 'The API key is missing a permission (named above). Appwrite > Overview > Integrations > API keys > your key > tick every Databases and Storage scope (read and write) > Update, then run again.';
  if (r.status === 401) return `This API key does not belong to Project ID ${PROJECT}. Create the key inside that project, or fix the Project ID.`;
  if (r.status === 404 && /project/.test(t)) return `Appwrite cannot find Project ID ${PROJECT} at ${ENDPOINT}. Check the Project ID and that the endpoint is the region shown in the project Settings.`;
  if (/maximum number|limit/.test(t)) return 'An Appwrite plan limit was reached. Reuse what you already have (the database ID must match APPWRITE_DATABASE_ID) or delete something unused in the console.';
  return '';
}
function fail(label, r) {
  console.error('  FAILED   ' + label + ' -> ' + r.status + ' ' + (r.data.message || ''));
  const h = hint(r); if (h) console.error('  WHY      ' + h);
  process.exit(1);
}

// ---- 0. Check the key first, so every missing permission is listed in ONE run -------------------------------
// A scope is checked by Appwrite before the request body, so an empty POST answers 401 (scope missing) or 400 (fine).
console.log('Checking the API key');
const PROBES = [
  ['databases.read', 'GET', `/databases/${DB}`], ['collections.read', 'GET', `/databases/${DB}/collections/orders`],
  ['attributes.read', 'GET', `/databases/${DB}/collections/orders/attributes`], ['documents.read', 'GET', `/databases/${DB}/collections/orders/documents`],
  ['buckets.read', 'GET', `/storage/buckets/${BUCKET}`],
  ['databases.write', 'POST', '/databases'], ['collections.write', 'POST', `/databases/${DB}/collections`],
  ['attributes.write', 'POST', `/databases/${DB}/collections/orders/attributes/string`], ['documents.write', 'POST', `/databases/${DB}/collections/orders/documents`],
  ['buckets.write', 'POST', '/storage/buckets'],
];
// Needed: every write scope plus databases.read and documents.read. collections.read, attributes.read and buckets.read only
// make the log nicer: without them the setup simply tries to create and treats "already exists" (409) as reuse.
const OPTIONAL = new Set(['collections.read', 'attributes.read', 'buckets.read']);
const missing = [], noRead = new Set();
for (const [scope, method, path] of PROBES) {
  const r = await api(method, path, method === 'POST' ? {} : undefined);
  if (r.status === 401 && /missing scope/i.test(text(r))) { if (OPTIONAL.has(scope)) noRead.add(scope); else missing.push(scope); }
  else if (r.status === 401 || (r.status === 404 && /project/i.test(text(r)))) fail('API key / Project ID check', r);
}
if (noRead.size) console.log('  note     the key has no ' + [...noRead].join(', ') + ': that is fine, existing items are detected when creating them');
if (missing.length) {
  console.error('  FAILED   the API key is missing these permissions: ' + missing.join(', '));
  console.error('  WHY      Appwrite > Overview > Integrations > API keys > your key > tick them (or every Databases and Storage scope, read and write) > Update. Then run again.');
  process.exit(1);
}
console.log('  ok       key is valid for project ' + PROJECT + ' and has the permissions this setup needs');

// ---- helpers: look first, create only what is missing ------------------------------------------------------
async function ensureOne(label, getPath, createPath, body) {
  const g = await api('GET', getPath);
  if (g.ok) { console.log('  exists   ' + label + ' (reused)'); return; }
  const unreadable = g.status === 401 && /missing scope/i.test(text(g));
  if (g.status !== 404 && !unreadable) fail(label, g);
  const c = await api('POST', createPath, body);
  if (c.ok) { console.log('  created  ' + label); return; }
  if (unreadable && c.status === 409) { console.log('  exists   ' + label + ' (reused)'); return; }
  if (c.status === 409 || c.status === 403) { // already there (409), or a plan limit that was hit while it exists (403)
    const again = await api('GET', getPath);
    if (again.ok) { console.log('  exists   ' + label + ' (reusing; create said ' + c.status + ')'); return; }
  }
  fail(label, c);
}

const str = (key, size, required = false) => ({ type: 'string', key, size, required });
const num = (key, required = false) => ({ type: 'float', key, required });
const int = (key, required = false) => ({ type: 'integer', key, required });
const SCHEMA = {
  orders: [str('orderId', 64, true), str('customer', 120, true), str('product', 160, true), str('status', 32, true), num('amount', true), str('date', 40, true), str('trackingId', 64, true), str('history', 4000), str('updatedBy', 120), str('accepted_by_name', 120), str('accepted_by_id', 64), str('accepted_at', 40), str('courier', 60), str('courierId', 80), str('courierLink', 400)],
  tasks: [str('title', 200, true), str('assignedTo', 120), str('status', 32), str('dueDate', 40)],
  inventory: [str('name', 200, true), str('sku', 64), int('stock'), num('price')],
  payments: [str('orderId', 64, true), num('amount'), str('method', 32), str('status', 32)],
  // Reimbursement claims (Payments page): one document per claim, the bill itself is a file in the bucket.
  claims: [str('claimNo', 32, true), str('claimantId', 64), str('claimant', 120), str('project', 160), num('amount', true), str('date', 40), str('paidBy', 64), str('status', 32, true), str('invoiceFileId', 64), str('invoiceName', 255), str('note', 400), str('paidOn', 40), str('approved_by_name', 120), str('approved_at', 40), str('paid_by_name', 120), str('paid_at', 40), str('history', 4000), str('product', 160), str('gst_bill', 8), str('sample', 4)],
  // Alerts & rules: which notifications each person has already read (one document per user, ids joined by commas).
  notification_reads: [str('userId', 64, true), str('ids', 12000)],
  // Support tickets (Support page): typed by hand, or imported from Gmail by api/gmail.js (document id gmail_<messageId> so an import is never doubled).
  tickets: [str('ticketNo', 32, true), str('customerName', 120), str('email', 160), str('phone', 40), str('orderNo', 64), str('problemType', 64), str('message', 5000), str('date', 40), str('status', 24, true), str('replies', 4800), str('taskId', 40), str('assignee', 64), str('source', 16), str('gmailId', 64), str('createdBy', 64), str('sample', 8)],
  // Small settings that Admin edits in the app (for example the address that receives the new-order / new-ticket mails).
  app_settings: [str('key', 64, true), str('value', 400)],
  users: [str('userId', 64, true), str('name', 120, true), str('title', 160), str('role', 32, true), str('email', 160), str('department', 120), str('status', 16, true)],
};
const DEMO = [
  ['REUDE101', 'Skyline Agro Pvt Ltd', 'DynoX 20 Survey Drone', 'placed', 185000, '2026-12-01'],
  ['REUDE102', 'Nova Survey Works', 'Flight Controller Kit', 'packed', 42500, '2026-11-29'],
  ['REUDE103', 'Delta Aerial Labs', '6S Battery Pack (x4)', 'shipped', 96000, '2026-11-27'],
  ['REUDE104', 'Orbit Farms', 'Propeller Set 30 inch', 'shipped', 18400, '2026-11-25'],
  ['REUDE105', 'Vertex Infra', 'Gimbal Camera Module', 'out_for_delivery', 128000, '2026-11-23'],
  ['REUDE106', 'Kite Logistics', 'Ground Control Station', 'delivered', 74500, '2026-11-18'],
];

// ---- 1. database, collections, columns ---------------------------------------------------------------------
console.log('Database ' + DB);
await ensureOne('database ' + DB, `/databases/${DB}`, '/databases', { databaseId: DB, name: 'REUDE' });
for (const [col, attrs] of Object.entries(SCHEMA)) {
  console.log('Collection ' + col);
  await ensureOne('collection ' + col, `/databases/${DB}/collections/${col}`, `/databases/${DB}/collections`, { collectionId: col, name: col, permissions: ANY, documentSecurity: false });
  const listed = await api('GET', `/databases/${DB}/collections/${col}/attributes`);
  if (!listed.ok && !noRead.has('attributes.read')) fail(col + ' columns', listed);
  const have = new Set((listed.data.attributes || []).map((a) => a.key));
  for (const a of attrs) {
    if (have.has(a.key)) { console.log('  exists   ' + col + '.' + a.key); continue; }
    const { type, ...rest } = a;
    const c = await api('POST', `/databases/${DB}/collections/${col}/attributes/${type}`, rest);
    if (c.ok) console.log('  created  ' + col + '.' + a.key);
    else if (c.status === 409) console.log('  exists   ' + col + '.' + a.key);
    else if (c.status === 400 && /maximum number or size of attributes/i.test(text(c))) {
      // Appwrite checks the row size BEFORE it checks for a duplicate, so a column that is already there answers 400 instead of 409.
      // Updating it (no change) tells the two cases apart: 200 = it exists, 404 = the row really is full.
      const u = await api('PATCH', `/databases/${DB}/collections/${col}/attributes/${type}/${a.key}`, { required: !!a.required, default: null });
      if (u.ok) console.log('  exists   ' + col + '.' + a.key + ' (reused)');
      else fail(col + '.' + a.key, c);
    }
    else fail(col + '.' + a.key, c);
  }
}
// No indexes are needed: the website only reads orders with a plain limit.

// ---- 2. file bucket ----------------------------------------------------------------------------------------
console.log('Bucket ' + BUCKET);
await ensureOne('bucket ' + BUCKET, `/storage/buckets/${BUCKET}`, '/storage/buckets', {
  bucketId: BUCKET, name: 'Team files', permissions: ANY, fileSecurity: false, enabled: true,
  maximumFileSize: 10 * 1024 * 1024, allowedFileExtensions: ['jpg', 'jpeg', 'png', 'pdf', 'doc', 'docx', 'xlsx', 'csv'],
});
// Also fix the settings of a bucket that already existed: Any can create/read/update/delete, File security off
// (delivery photos and payment bills are read by the browser and attached to e-mails by the server without a login).
{
  const u = await api('PUT', `/storage/buckets/${BUCKET}`, {
    name: 'Team files', permissions: ANY, fileSecurity: false, enabled: true,
    maximumFileSize: 10 * 1024 * 1024, allowedFileExtensions: ['jpg', 'jpeg', 'png', 'pdf', 'doc', 'docx', 'xlsx', 'csv'],
  });
  console.log(u.ok ? '  ok       bucket permissions: Any create/read/update/delete, File security off' : '  note     could not change the bucket settings (' + u.status + ' ' + String((u.data && u.data.message) || '') + ')');
}

// ---- 3. wait for the columns, then add the 6 demo orders that are missing ----------------------------------
// Columns are created in the background; documents can only be added once they are all "available".
process.stdout.write('Waiting for columns');
for (let i = 0; i < 120 && !noRead.has('attributes.read'); i++) {
  const r = await api('GET', `/databases/${DB}/collections/orders/attributes`);
  const list = (r.data && r.data.attributes) || [];
  const bad = list.find((a) => a.status === 'failed' || a.status === 'stuck');
  if (bad) { console.log(''); console.error('  FAILED   column orders.' + bad.key + ' is ' + bad.status + ' ' + (bad.error || '')); process.exit(1); }
  if (list.length >= SCHEMA.orders.length && list.every((a) => a.status === 'available')) break;
  process.stdout.write('.'); await new Promise((ok) => setTimeout(ok, 1000));
}
console.log('');

const cur = await api('GET', `/databases/${DB}/collections/orders/documents?` + new URLSearchParams({ 'queries[0]': JSON.stringify({ method: 'limit', values: [100] }) }));
if (!cur.ok) fail('read orders', cur);
const ids = new Set((cur.data.documents || []).map((d) => d.$id)), demoIds = new Set(DEMO.map((d) => d[0]));
if ([...ids].some((id) => !demoIds.has(id))) console.log('Orders already holds real orders: demo orders not added.');
else {
  for (const [orderId, customer, product, status, amount, date] of DEMO) {
    if (ids.has(orderId)) { console.log('  exists   order ' + orderId); continue; }
    let c;
    for (let tries = 0; tries < 90; tries++) { // a 400 right after creating the columns means they are not ready yet
      c = await api('POST', `/databases/${DB}/collections/orders/documents`, { documentId: orderId, data: { orderId, customer, product, status, amount, date, trackingId: orderId } });
      if (c.status !== 400 || !noRead.has('attributes.read')) break;
      await new Promise((ok) => setTimeout(ok, 1000));
    }
    if (c.ok) console.log('  created  order ' + orderId);
    else if (c.status === 409) console.log('  exists   order ' + orderId);
    else fail('order ' + orderId, c);
  }
}
console.log('\nSetup finished.');
