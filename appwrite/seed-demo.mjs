// appwrite/seed-demo.mjs - puts a few demo files into the Appwrite bucket so "Storage & Backups" is not empty
// for a demo: invoices, a customer sheet, a new-orders sheet and backups. Safe to run again: every file has a
// fixed id, and a file that already exists is skipped. Nothing is ever deleted.
//   APPWRITE_ENDPOINT=... APPWRITE_PROJECT_ID=... APPWRITE_API_KEY=... APPWRITE_BUCKET_ID=team_files node appwrite/seed-demo.mjs
const E = (process.env.APPWRITE_ENDPOINT || 'https://cloud.appwrite.io/v1').replace(/\/+$/, '');
const P = process.env.APPWRITE_PROJECT_ID, K = process.env.APPWRITE_API_KEY, BUCKET = process.env.APPWRITE_BUCKET_ID || 'team_files';
if (!P || !K) { console.error('Set APPWRITE_PROJECT_ID and APPWRITE_API_KEY.'); process.exit(1); }

// Smallest possible text PDF (one page, Helvetica) - enough to open in any viewer.
function pdf(title, lines) {
  const esc = (t) => String(t).replace(/[\\()]/g, '\\$&');
  let y = 790, body = `BT /F1 18 Tf 50 ${y} Td (${esc(title)}) Tj ET\n`;
  y -= 34;
  for (const l of lines) { body += `BT /F1 11 Tf 50 ${y} Td (${esc(l)}) Tj ET\n`; y -= 18; }
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(body)} >>\nstream\n${body}endstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let out = '%PDF-1.4\n', offs = [];
  objs.forEach((o, i) => { offs.push(Buffer.byteLength(out)); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('') + `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
const csv = (rows) => Buffer.from('﻿' + rows.map((r) => r.map((c) => /[",\n]/.test(String(c)) ? '"' + String(c).replace(/"/g, '""') + '"' : c).join(',')).join('\n') + '\n', 'utf8');
const ORD = [['REUDE101', 'Skyline Agro Pvt Ltd', 'DynoX 20 Survey Drone', 185000, '2026-12-01'], ['REUDE102', 'Nova Survey Works', 'Flight Controller Kit', 42500, '2026-11-29'], ['REUDE103', 'Delta Aerial Labs', '6S Battery Pack (x4)', 96000, '2026-11-27'], ['REUDE104', 'Orbit Farms', 'Propeller Set 30 inch', 18400, '2026-11-25'], ['REUDE105', 'Vertex Infra', 'Gimbal Camera Module', 128000, '2026-11-23'], ['REUDE106', 'Kite Logistics', 'Ground Control Station', 74500, '2026-11-18']];
const inr = (n) => 'Rs ' + n.toLocaleString('en-IN');
const invoice = (o, no) => pdf('REUDE Technologies - Tax Invoice ' + no, ['Order: ' + o[0], 'Customer: ' + o[1], 'Item: ' + o[2], 'Date: ' + o[4], 'Amount: ' + inr(o[3]), 'GST 18%: ' + inr(Math.round(o[3] * 0.18)), 'Total: ' + inr(Math.round(o[3] * 1.18)), '', 'Demo document for the platform demo.']);
const FILES = [
  ['demo_invoice_101', 'Invoice-INV-1101-REUDE101-Skyline-Agro.pdf', 'application/pdf', invoice(ORD[0], 'INV-1101')],
  ['demo_invoice_103', 'Invoice-INV-1103-REUDE103-Delta-Aerial-Labs.pdf', 'application/pdf', invoice(ORD[2], 'INV-1103')],
  ['demo_invoice_106', 'Invoice-INV-1106-REUDE106-Kite-Logistics.pdf', 'application/pdf', invoice(ORD[5], 'INV-1106')],
  ['demo_customers', 'Customer-Details-Master.csv', 'text/csv', csv([['Customer', 'City', 'Contact', 'Email', 'GSTIN'], ['Skyline Agro Pvt Ltd', 'Pune', 'Demo contact', 'accounts@skyline-agro.example', '27ABCDE1234F1Z5'], ['Nova Survey Works', 'Hyderabad', 'Demo contact', 'orders@nova-survey.example', '36ABCDE1234F1Z5'], ['Delta Aerial Labs', 'Bengaluru', 'Demo contact', 'buy@delta-aerial.example', '29ABCDE1234F1Z5'], ['Orbit Farms', 'Coimbatore', 'Demo contact', 'farm@orbit-farms.example', '33ABCDE1234F1Z5'], ['Vertex Infra', 'Chennai', 'Demo contact', 'projects@vertex-infra.example', '33ABCDE5678F1Z5'], ['Kite Logistics', 'Mumbai', 'Demo contact', 'ops@kite-logistics.example', '27ABCDE5678F1Z5']])],
  ['demo_new_orders', 'New-Orders-Dec-2026.csv', 'text/csv', csv([['Order', 'Customer', 'Product', 'Amount', 'Date'], ...ORD])],
  ['demo_backup_orders', 'Backup-Orders-2026-12-10.csv', 'text/csv', csv([['Order', 'Customer', 'Product', 'Amount', 'Date', 'Status'], ...ORD.map((o) => [...o, 'Placed'])])],
  ['demo_spec', 'DynoX-20-Specification-Sheet.pdf', 'application/pdf', pdf('DynoX 20 - Specification sheet', ['Thrust stand for drone motor and propeller testing.', 'Pilot product of the Order-to-Delivery platform.', '', 'Demo document for the platform demo.'])],
  ['demo_po', 'Purchase-Order-PO-1001-Vendor-Copy.pdf', 'application/pdf', pdf('Purchase order PO-1001', ['Vendor: element14', 'Item: sample raw material', 'Qty: 10', 'Expected: 2026-12-20', '', 'Demo document for the platform demo.'])],
];
let made = 0, kept = 0;
for (const [id, name, type, buf] of FILES) {
  const fd = new FormData(); fd.append('fileId', id); fd.append('file', new Blob([buf], { type }), name);
  const r = await fetch(`${E}/storage/buckets/${BUCKET}/files`, { method: 'POST', headers: { 'X-Appwrite-Project': P, 'X-Appwrite-Key': K }, body: fd });
  if (r.status === 201 || r.status === 200) { made++; console.log('  added   ' + name); }
  else if (r.status === 409) { kept++; console.log('  exists  ' + name); }
  else { const t = await r.text(); console.error(`  FAILED  ${name} -> ${r.status} ${t.slice(0, 200)}`); process.exit(1); }
}
console.log(`Demo files: ${made} added, ${kept} already there.`);
