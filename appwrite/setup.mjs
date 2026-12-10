// appwrite/setup.mjs - one-time setup of the REUDE database, collections and file bucket in Appwrite.
// Safe to run again: anything that already exists is kept.
//
//   APPWRITE_PROJECT_ID=<project id> APPWRITE_API_KEY=<server key> node appwrite/setup.mjs
//
// Create the key in the Appwrite console: Overview > Integrations > API keys. Scopes needed:
// databases.read/write, collections.read/write, attributes.read/write, documents.read/write,
// buckets.read/write. Keep the key on your computer only; never put it in the repo or the website.
const ENDPOINT = (process.env.APPWRITE_ENDPOINT || 'https://cloud.appwrite.io/v1').replace(/\/+$/, '');
const PROJECT = process.env.APPWRITE_PROJECT_ID, KEY = process.env.APPWRITE_API_KEY;
const DB = process.env.APPWRITE_DATABASE_ID || 'reude_db', BUCKET = process.env.APPWRITE_BUCKET_ID || 'team_files';
if (!PROJECT || !KEY) { console.error('Set APPWRITE_PROJECT_ID and APPWRITE_API_KEY first.'); process.exit(1); }

const ANY = ['read("any")', 'create("any")', 'update("any")', 'delete("any")'];
async function api(method, path, body) {
  const res = await fetch(ENDPOINT + path, { method, headers: { 'X-Appwrite-Project': PROJECT, 'X-Appwrite-Key': KEY, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}
async function ensure(label, method, path, body) {
  const r = await api(method, path, body);
  if (r.ok) console.log('  created  ' + label);
  else if (r.status === 409) console.log('  exists   ' + label);
  else { console.error('  FAILED   ' + label + ' -> ' + r.status + ' ' + (r.data.message || '')); process.exit(1); }
}

const str = (key, size, required = false) => ({ type: 'string', key, size, required });
const num = (key, required = false) => ({ type: 'float', key, required });
const int = (key, required = false) => ({ type: 'integer', key, required });
const SCHEMA = {
  orders: [str('orderId', 64, true), str('customer', 120, true), str('product', 160, true), str('status', 32, true), num('amount', true), str('date', 40, true), str('trackingId', 64, true)],
  tasks: [str('title', 200, true), str('assignedTo', 120), str('status', 32), str('dueDate', 40)],
  inventory: [str('name', 200, true), str('sku', 64), int('stock'), num('price')],
  payments: [str('orderId', 64, true), num('amount'), str('method', 32), str('status', 32)],
};
const DEMO = [
  ['REUDE101', 'Skyline Agro Pvt Ltd', 'DynoX 20 Survey Drone', 'Placed', 185000, '2026-12-01'],
  ['REUDE102', 'Nova Survey Works', 'Flight Controller Kit', 'Packed', 42500, '2026-11-29'],
  ['REUDE103', 'Delta Aerial Labs', '6S Battery Pack (x4)', 'Shipped', 96000, '2026-11-27'],
  ['REUDE104', 'Orbit Farms', 'Propeller Set 30 inch', 'Shipped', 18400, '2026-11-25'],
  ['REUDE105', 'Vertex Infra', 'Gimbal Camera Module', 'Out for Delivery', 128000, '2026-11-23'],
  ['REUDE106', 'Kite Logistics', 'Ground Control Station', 'Delivered', 74500, '2026-11-18'],
];

console.log('Database ' + DB);
await ensure('database ' + DB, 'POST', '/databases', { databaseId: DB, name: 'REUDE' });
for (const [col, attrs] of Object.entries(SCHEMA)) {
  console.log('Collection ' + col);
  await ensure('collection ' + col, 'POST', `/databases/${DB}/collections`, { collectionId: col, name: col, permissions: ANY, documentSecurity: false });
  for (const a of attrs) {
    const { type, ...rest } = a;
    await ensure(`${col}.${a.key}`, 'POST', `/databases/${DB}/collections/${col}/attributes/${type}`, rest);
  }
}
console.log('Bucket ' + BUCKET);
await ensure('bucket ' + BUCKET, 'POST', '/storage/buckets', {
  bucketId: BUCKET, name: 'Team files', permissions: ANY, fileSecurity: false, enabled: true,
  maximumFileSize: 10 * 1024 * 1024, allowedFileExtensions: ['jpg', 'jpeg', 'png', 'pdf', 'doc', 'docx', 'xlsx', 'csv'],
});

// Attributes are created in the background; wait until they are all "available" before adding documents.
process.stdout.write('Waiting for attributes');
for (let i = 0; i < 120; i++) {
  const r = await api('GET', `/databases/${DB}/collections/orders/attributes`);
  const list = (r.data && r.data.attributes) || [];
  if (list.length >= SCHEMA.orders.length && list.every((a) => a.status === 'available')) break;
  process.stdout.write('.'); await new Promise((ok) => setTimeout(ok, 1000));
}
console.log('');

const have = await api('GET', `/databases/${DB}/collections/orders/documents`);
if (have.ok && (have.data.total || 0) === 0) {
  console.log('Adding 6 demo orders');
  for (const [orderId, customer, product, status, amount, date] of DEMO) {
    await ensure('order ' + orderId, 'POST', `/databases/${DB}/collections/orders/documents`, { documentId: orderId, data: { orderId, customer, product, status, amount, date, trackingId: orderId } });
  }
} else console.log('Orders already has data, demo orders not added.');

console.log(`
Done. Two more things (they cannot be done with an API key):
  1. Appwrite console > Overview > Add platform > Web > hostname: reude-platform.vercel.app
     (add localhost too if you test locally). Without this the browser blocks the requests.
  2. Vercel > reude-platform > Settings > Environment Variables, add:
       VITE_APPWRITE_ENDPOINT    = ${ENDPOINT}
       VITE_APPWRITE_PROJECT_ID  = ${PROJECT}
       VITE_APPWRITE_DATABASE_ID = ${DB}
       VITE_APPWRITE_BUCKET_ID   = ${BUCKET}
     then redeploy.
`);
