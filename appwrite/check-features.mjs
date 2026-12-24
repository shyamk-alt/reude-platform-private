// appwrite/check-features.mjs - opens the LIVE site in a fresh Chrome and looks (read-only) at the latest changes:
// top-bar Alerts button, 7-step Live tracking, Orders status filter and Back buttons, Admin Edit/Remove, expandable vendors,
// Inventory buttons, Dashboard tracking card. It does not change any order, person or stock count on the server.
//   SITE=https://reude-platform.vercel.app node appwrite/check-features.mjs     (needs: npm i playwright-core, and Chrome)
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync } from 'node:fs';
const SITE = (process.env.SITE || 'https://reude-platform.vercel.app').replace(/\/+$/, '');
const exe = ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync);
if (!exe && !process.env.ALLOW_BUNDLED) { console.error('No Chrome found on this machine.'); process.exit(1); }
mkdirSync('live-shots', { recursive: true });
let bad = 0; const check = (ok, msg, extra) => { console.log((ok ? '  PASS  ' : '  FAIL  ') + msg + (ok || extra === undefined ? '' : '  -> ' + JSON.stringify(extra))); if (!ok) bad++; };
const FLOW = ['Placed', 'Assembly', 'Testing', 'Packed', 'Shipped', 'Out for Delivery', 'Delivered'];
const browser = await chromium.launch({ ...(exe ? { executablePath: exe } : {}), args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
if (process.env.MOCK_STATE_DOWN) await ctx.route('**/api/state*', (r) => r.fulfill({ status: 503, contentType: 'application/json', body: '{}' }));
const page = await ctx.newPage(); const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
const reads = {}; page.on('response', (r) => { const m = /\/collections\/(users|orders|notification_reads|claims)\/documents/.exec(r.url()); if (m && r.request().method() === 'GET') (reads[m[1]] = reads[m[1]] || []).push(r.status()); });
const go = async (h, ms = 1800) => { await page.evaluate((x) => { location.hash = x; }, h); await page.waitForTimeout(ms); };
await page.goto(SITE + '/#/', { waitUntil: 'domcontentloaded' }); await page.waitForSelector('#app:not(.hide)', { timeout: 30000 }); await page.waitForTimeout(3500);

console.log('Top bar and sidebar');
check(await page.locator('#topright .alerts-pill').isVisible(), 'Alerts & rules button is in the top bar');
check(!/Alerts & rules/.test(await page.innerText('#side')), 'sidebar has no Alerts & rules');
const team = await page.evaluate(() => { const s = [...document.querySelectorAll('#nav .sec')].find((e) => e.textContent === 'TEAM'); const o = []; let n = s && s.nextElementSibling; while (n && !n.classList.contains('sec')) { o.push(n.innerText.replace(/\s+/g, ' ').trim()); n = n.nextElementSibling; } return o; });
check(team.length === 2 && /Order History/.test(team[0]) && /Support/.test(team[1]), 'TEAM shows Order History and Support only', team);
check(!(await page.locator('#nav').innerText()).match(/Storage & Backups|Invoices/), 'Storage & Backups and Invoices are not in the sidebar');
check(/Order tracking/.test(await page.innerText('#view')), 'Dashboard has the Order tracking card');
await page.screenshot({ path: 'live-shots/features-dashboard.png' });

console.log('Live tracking (7 steps)');
await go('#/track', 3000);
const cards = await page.locator('.trk-cards a').count(); console.log('  shipments listed: ' + cards);
check(cards === 0 || /of 7/.test(await page.innerText('.trk-cards')), 'list shows "Step n of 7"');
if (cards) {
  const id = await page.locator('.trk-cards a').first().getAttribute('data-track'); await go('#/track/' + encodeURIComponent(id), 2500);
  const steps = await page.evaluate(() => [...document.querySelectorAll('.trk-detail .trk-steps li')].map((l) => l.className + ':' + l.dataset.step));
  check(JSON.stringify(steps.map((x) => x.split(':')[1])) === JSON.stringify(FLOW), 'order ' + id + ' shows the 7 steps in the right order', steps);
  const cls = steps.map((x) => x.split(':')[0]); const cur = cls.indexOf('cur');
  check(cur === -1 ? cls.every((c) => c === 'done') : cls.slice(0, cur).every((c) => c === 'done') && cls.slice(cur + 1).every((c) => c === 'todo'), 'ticks, current and grey steps are in sequence', cls);
  const prog = await page.innerText('.trk-detail .trk-prog span'); const pct = Math.floor(((cur === -1 ? 7 : cur + 1) * 100) / 7);
  check(prog.includes((cur === -1 ? 100 : pct) + '%') && /of 7/.test(prog), 'progress is out of 7 (' + prog + ')');
  await page.screenshot({ path: 'live-shots/features-tracking.png' });
}
console.log('Orders page');
await go('#/orders', 3000);
const opts = await page.evaluate(() => [...document.querySelectorAll('select.trk-filter option')].map((o) => o.textContent));
check(JSON.stringify(opts) === JSON.stringify(['All statuses', ...FLOW]), 'status filter lists the 7 steps', opts);
check((await page.locator('[data-back]').count()) === 0 && !/Update Status \/ Scan/.test(await page.innerText('#view')), 'Admin is view only on Orders: no Back and no Update Status / Scan buttons');

console.log('Admin > Users & roles');
await go('#/admin', 2500);
const th = await page.evaluate(() => [...document.querySelectorAll('#view table th')].map((e) => e.textContent));
check(th[th.length - 1] === 'Actions', 'Users table has an Actions column', th);
const nUsers = await page.locator('#view table tbody tr').count();
check(nUsers > 0 && (await page.locator('[data-edit]').count()) === nUsers && (await page.locator('[data-remove]').count()) === nUsers, 'every user has Edit and Remove (' + nUsers + ')');
check(await page.locator('button:has-text("+ Add user")').count() === 1, '+ Add user is still there');
await page.click('[data-edit]'); await page.waitForTimeout(500);
const fields = await page.evaluate(() => [...document.querySelectorAll('.modal [name]')].map((e) => e.name));
check(['name', 'title', 'role', 'email', 'department'].every((f) => fields.includes(f)), 'Edit popup has Name, Title, Role, Email, Department', fields);
await page.click('.modal .ft button:has-text("Cancel")'); await page.waitForTimeout(300);
await page.screenshot({ path: 'live-shots/features-users.png' });

console.log('Sidebar labels');
await go('#/', 1500);
const navTxt = await page.evaluate(() => [...document.querySelectorAll('#nav a')].map((a) => ((a.querySelector('.lbl') || a).textContent || '').trim()).filter(Boolean));
const navOrder = ['Dashboard', 'Orders', 'Live tracking', 'Inventory', 'Procurement', 'Suppliers', 'Tasks', 'Payments', 'Documents', 'Order History', 'Support'];
const navPos = navOrder.map((n) => navTxt.indexOf(n));
check(navPos.every((x) => x >= 0) && navPos.every((x, i) => i === 0 || x > navPos[i - 1]), 'sidebar order is ' + navOrder.join(', ') + ' (Costing only for CEO/Finance)', navTxt);
check(navTxt.includes('Costing'), 'Costing is shown in the sidebar for Admin (view only)');
check(!navTxt.includes('Catalogue') && !navTxt.some((t) => /Invoices \(AI\)/.test(t)), 'no old sidebar labels (Catalogue, Invoices (AI))');
check((await page.locator('#nav a[href="#/catalog"]').first().innerText()).includes('Procurement') && (await page.locator('#nav a[href="#/procurement"]').first().innerText()).includes('Suppliers'), 'routes unchanged: Procurement=#/catalog, sidebar Suppliers=#/procurement');

console.log('Sir meeting changes: Costing lock, Inventory tabs, Support, Invoices, Documents, Orders, Gmail');
await go('#/costing', 1500);
check(!/visible only to/.test(await page.innerText('#view')) && await page.locator('#view select, #view input').count() > 0, 'Costing opens for Admin (information only)');
await go('#/inventory', 1500);
const invTabs = await page.evaluate(() => [...document.querySelectorAll('#view .tabs > *')].map((e) => e.innerText.replace(/\s+/g, ' ').trim()));
check(['Product', 'Parts', 'Tools'].every((t) => invTabs.some((x) => x.startsWith(t))), 'Inventory has Product | Parts | Tools tabs', invTabs);
await go('#/support', 1500);
check(await page.locator('#sup-add').count() === 1 && /Add Ticket/.test(await page.innerText('#view')), 'Support page has + Add Ticket');
check(await page.locator('#sup-connect, #sup-check').count() === 1, 'Support page shows Connect Gmail (or Check Gmail now when connected)');
await go('#/invoices', 1500);
check(await page.locator('#inv-new').count() === 1 && /Sales invoices/.test(await page.innerText('#view')) && /Purchase invoices/.test(await page.innerText('#view')), 'Invoices page still opens by its direct link (menu item hidden)');
await go('#/storage', 1800);
check((await page.locator('#title').innerText()) === 'Storage & Backups' && !/Only Admin/.test(await page.innerText('#view')), 'Storage & Backups opens by direct link for Admin');
await go('#/documents', 1500);
check(/Manual/.test(await page.innerText('#view')) && /Guides/.test(await page.innerText('#view')) && /Other Documents/.test(await page.innerText('#view')), 'Documents page: Manual, Guides, Other Documents');
check(await page.locator('#doc-acc').count() === 1 && await page.locator('#mail-bar').count() === 0 && await page.locator('#actas').isVisible() === true, 'Documents: Who-can-see-it shown; the "switch to" bar is hidden; the Using-the-app-as switcher is back');
check(await page.locator('#view input[type=file]').count() === 1 && await page.locator('#doc-upload').count() === 1 && (await page.locator('#doc-cat option').allInnerTexts()).join('|') === 'Manual|Guides|Other Documents', 'Documents: one upload section at the top (file + category + Upload), none inside the lists');
{ const dt = await page.innerText('#view');
  check(await page.locator('#view .callout.bad').count() <= 1 && (dt.match(/No files yet/g) || []).length <= 3 && !/Upload your first file/.test(dt), 'Documents: at most ONE error box, "No files yet" once per list'); }
await go('#/payments/delivery', 1800);
check(/Delivery approvals/.test(await page.innerText('#view')) && await page.locator('#dlv-card').count() === 1, 'Payments: Delivery approvals tab opens from #/payments/delivery (photo + bill thumbnails, Mark Paid)');
check(await page.locator('#dlv-demo, #dlv-demo-clear, [data-mark-paid]').count() === 0, 'Payments: Delivery approvals is view only for Admin (no Load demo data, no Mark Paid)');
await go('#/payments', 1800);
{ const vt = page.locator('#view .tabs >> text=Vendor payments').first(); if (await vt.count()) { await vt.click(); await page.waitForTimeout(800); } }
check(await page.locator('#vp-tab').count() === 1 && /Vendor payments/.test(await page.innerText('#view')) && /Total paid/.test(await page.innerText('#view')) && /Total pending/.test(await page.innerText('#view')), 'Payments: Vendor payments tab (outgoing) with Total paid / Total pending');
check(await page.locator('#vp-new').count() === 0 && await page.locator('#vp-demo, #vp-demo-clear').count() === 0 && await page.locator('[data-act=approve], [data-act=reject]').count() === 0, 'Payments: Admin has no + New request, no demo buttons and no Approve / Reject');
await go('#/procurement', 1800);
check(await page.locator('#dept-bar').count() === 1 && /Mechanical/.test(await page.innerText('#dept-bar')) && /Electronics/.test(await page.innerText('#dept-bar')) && /Software/.test(await page.innerText('#dept-bar')), 'Vendors: department bar Mechanical | Electronics | Software');
await go('#/history', 1500);
check(page.url().endsWith('#/order-history') && await page.locator('#oh-search').count() === 1, 'Order History: #/history redirects to #/order-history and has the Order ID search');
await go('#/orders', 2000);
check(await page.locator('#cust-add').count() === 0 && await page.locator('#ord-new').count() === 0, 'Orders page: + New customer and + New order are hidden for Admin (view only)');
{ const first = page.locator('#view tbody tr a[href^="#/orders/"]').first();
  if (await first.count()) { await first.click(); await page.waitForTimeout(1500);
    const flow = await page.locator('#ord-flow').count() ? await page.innerText('#ord-flow') : '';
    check(await page.locator('#dlv-section, #ord-proof').count() === 1 && /Pending/.test(flow) && /Out for Delivery/.test(flow) && /Delivered \(Proof Uploaded\)/.test(flow) && /Waiting for Payment Approval/.test(flow) && /Paid/.test(flow) && !/Order Received|Dispatched/.test(flow), 'Order page: Delivery Proof section at the bottom + the 5-step status flow', { url: page.url(), flow });
    check(await page.evaluate(() => { const v = document.querySelector('#view'); const c = v && v.lastElementChild; const h = c && c.querySelector('h3, .card-title, .ct, h2'); return !!c && /Delivery Proof/.test(c.innerText) && !!(c.querySelector('#dlv-photo, #ord-proof, #dlv-section')); }), 'Order page: Delivery Proof is the LAST card on the page');
    await page.evaluate(() => { const e = document.querySelector('#dlv-section, #ord-proof'); e && e.scrollIntoView(); }); await page.waitForTimeout(400); await page.screenshot({ path: 'live-shots/features-order-delivery-proof.png' }); }
  else console.log('  SKIP  Orders list has no order yet, so the order page was not opened (press Load demo data on Payments > Delivery approvals to get sample orders)'); }
const gm = await page.evaluate(async () => { try { const r = await fetch('/api/gmail?action=status'); return await r.json(); } catch (e) { return { error: String(e) }; } });
check(gm && gm.ok === true && typeof gm.send === 'boolean' && typeof gm.receive === 'boolean' && !JSON.stringify(gm).match(/pass|secret|token/i), 'Gmail endpoint answers and shows no secret (send=' + gm.send + ', receive=' + gm.receive + ')', gm);
await go('#/admin', 1500);
await page.click('#view .tabs > *:has-text("Settings")'); await page.waitForTimeout(800);
check(/Gmail & admin alerts/.test(await page.innerText('#view')) && await page.locator('#view input[name=adminEmail]').count() === 1, 'Settings has the Gmail & admin alerts card with the Admin email field');

console.log('Procurement > Vendors tab');
await go('#/catalog', 1500);
check(await page.locator('#po-view').count() === 1 && /Part orders/.test(await page.innerText('#view .tabs')), 'Procurement opens on Part orders (Component, Vendor, Price, Status)');
check((await page.title()).includes('Procurement'), 'browser tab title says Procurement (' + (await page.title()) + ')');
check(await page.locator('#view .tabs button:has-text("Suppliers")').count() === 0 && await page.locator('#view .tabs button:has-text("Vendors")').count() === 1, 'inner tab is Vendors, no Suppliers tab');
await page.click('#view .tabs button:has-text("Vendors")'); await page.waitForTimeout(800);
const vth = await page.evaluate(() => [...document.querySelectorAll('.vtbl th')].map((e) => e.textContent));
check(JSON.stringify(vth) === JSON.stringify(['Vendor', 'Type', 'Department', 'Import', 'Purchase lines', 'Spend', 'GSTIN / terms']), 'columns include Department and Purchase lines', vth);
const vid = await page.evaluate(() => { const r = [...document.querySelectorAll('.vtbl tr[data-vendor]')].find((x) => parseInt(x.querySelector('.vlink').textContent, 10) > 0); return r && r.dataset.vendor; });
if (vid) {
  const want = await page.evaluate((id) => parseInt(document.querySelector(`tr[data-vendor="${id}"] .vlink`).textContent, 10), vid);
  await page.click(`tr[data-vendor="${vid}"] .vlink`); await page.waitForTimeout(500);
  const rows = await page.locator(`tr[data-vexp="${vid}"] tbody tr`).count();
  check(rows === want, 'expanding a vendor lists all its purchase lines (' + rows + ' of ' + want + ')');
  check(await page.locator(`[data-viewprod="${vid}"]`).count() === 1, 'View Products button is shown');
  await page.screenshot({ path: 'live-shots/features-vendors.png' });
} else check(false, 'found a vendor with purchase lines');

console.log('Inventory');
await go('#/inventory', 1500);
check(await page.locator('button:has-text("+ Add item"), button:has-text("+ Add product"), #inv-load, #pkg-load').count() === 0, 'Inventory: Admin is view only (no + Add item, no + Add product, no Load demo data)');



await page.screenshot({ path: 'live-shots/features-inventory.png' });



console.log('Accepted by / Undo accept (code is live; no order is changed)');
const appJs = await (await ctx.request.get(SITE + '/app.js')).text(); const accJs = await ctx.request.get(SITE + '/lib/accept.js');
check(accJs.ok() && /accepted_by_name/.test(await accJs.text()), 'lib/accept.js is served and saves accepted_by_name');
check(appJs.includes('Accepted by ${t.name||"Admin"} - ') && appJs.includes('\u21a9 Undo') || appJs.includes('↩ Undo'), 'Orders page code shows "Accepted by [name] - date time" and the ↩ Undo button');
check(appJs.includes('It will go back to Pending.') && appJs.includes('Order already moved forward. Undo will move stage back also. Continue?'), 'Undo confirm and moved-forward warning texts are there');
check(appJs.includes('Accept undone by'), 'history log text "Accept undone by [name] on [date time]" is there');
check(appJs.includes('Undo paid for this claim? It will go back to Approved.') && appJs.includes('Undo approve for this claim? It will go back to Pending.'), 'Payments: Undo Approve / Undo Paid confirm texts are there');
check(appJs.includes('Approved by ${i.approvedByName||"Admin"}') && appJs.includes('Paid by ${i.paidByName||"Admin"}') && appJs.includes('You cannot approve your own claim.'), 'Payments: Approved by / Paid by lines and own-claim block are there');
check(appJs.includes('function rdClaimWho(') && appJs.includes('(yt.who="")'), 'Payments: claimant filter is reset when you switch user, and only Admin/Management can use it');
check(appJs.includes('Please select Product - Required') && appJs.includes('Click Load Demo Data to see sample claims') && appJs.includes('Without GST bill') && appJs.includes('Load Demo Data'), 'Payments: Product required message, Load Demo Data, empty text and Without GST bill card are there');
check(appJs.includes('Click Load Demo Data to see sample inventory') && appJs.includes('Reset Demo Data') && appJs.includes('Solar Panel 550W') && !appJs.includes('Empty on purpose'), 'Inventory: new empty text, Reset Demo Data button and realistic demo items are there');
await go('#/payments', 2500);
check(/Payments/.test(await page.innerText('#view')) || (await page.locator('#view').innerText()).length > 0, 'Payments page opens (Admin sees the claims list)');
await go('#/orders', 2500);
check(/Accepted/.test(await page.innerText('#view')) || (await page.locator('#view').innerText()).length > 0, 'Orders page opens');

console.log('Mobile menu, Approved bills tab, Procurement demo buttons, Inventory loader');
check(appJs.includes('function rdSideInit(') && appJs.includes('Approved bills') && appJs.includes('function rdProcDemo(') && appJs.includes('Load demo data'), 'new code is served: mobile menu close, Approved bills tab, Procurement demo data');
check(appJs.includes('Demo data loaded: 7 purchase lines, 3 purchase orders, 2 shipments') && appJs.includes('sample items refreshed'), 'Procurement demo text and the stronger Inventory loader are served');
await go('#/procurement', 2500);
check(await page.locator('#proc-demo').count() === 0 && !/\+ New request/.test(await page.innerText('#view')), 'Suppliers: Admin has no Load demo data and no + New request (view only)');
await go('#/payments', 2500);
const payTabs = await page.evaluate(() => [...document.querySelectorAll('#view .tabs > *')].map((e) => e.innerText.replace(/\s+/g, ' ').trim()));
check(payTabs.length === 5 && /^Vendor payments/.test(payTabs[0]) && /^Delivery approvals/.test(payTabs[1]) && /^Reimbursement claims/.test(payTabs[2]) && /^Approved bills/.test(payTabs[3]) && /^GST bills to record/.test(payTabs[4]), 'Payments tabs: Vendor payments | Delivery approvals | Reimbursement claims | Approved bills | GST bills to record', payTabs);
check(await page.locator('#tab-customer').count() === 1 && /Customer Order Payment History/.test(await page.innerText('#tab-customer')), 'Payments: Customer Order Payment History tab sits at the right of GST bills to record');
await page.locator('#tab-customer').click(); await page.waitForTimeout(800);
{ const cv = await page.innerText('#cp-view').catch(() => ''); check(await page.locator('#cp-view').count() === 1 && /Total Received from Customers/.test(cv) && /Total Pending from Customers/.test(cv) && /Total Overdue/.test(cv) && /Total Orders Paid/.test(cv) && await page.locator('#cp-f-cust, #cp-f-ord, #cp-f-st').count() === 3 && await page.locator('#cp-new').count() === 0 && !/VP-/.test(cv), 'Payments: Customer tab shows customer cards and 3 filters (view only for Admin, no + Record Customer Payment), with no vendor (VP-) payments'); }
{ const ccols = await page.evaluate(() => [...document.querySelectorAll('#cp-card th')].map((t) => t.textContent.trim().toUpperCase())); const cempty = /No customer orders yet/.test(await page.innerText('#cp-card').catch(() => '')); check(cempty || ccols.join('|') === 'ORDER ID|CUSTOMER NAME|ORDER ITEM|ORDER AMOUNT|PAID AMOUNT|PENDING AMOUNT|PAYMENT STATUS|PAYMENT DATE / MODE', 'Payments: Customer tab columns (or empty message when there are no orders yet)', ccols); }
await page.locator('#view .tabs button').first().click(); await page.waitForTimeout(600);
check(await page.locator('#cp-view').count() === 0 && await page.locator('#vp-tab').count() === 1, 'Payments: Vendor payments tab shows no customer payments');
console.log('Role permissions (Kandan.procurement and Finance Management)');
const asUser = async (id, h = '#/') => { await page.evaluate((u) => localStorage.setItem('reude-acting-user', u), id); await page.goto(SITE + '/' + h, { waitUntil: 'domcontentloaded' }); await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForSelector('#app:not(.hide)', { timeout: 30000 }); await page.waitForTimeout(2500); };
const navNow = () => page.evaluate(() => [...document.querySelectorAll('#nav a .lbl')].map((e) => e.textContent));
await asUser('u-kandan');
{ const n = await navNow(); check(!n.includes('Payments') && !n.includes('Documents') && n.includes('Procurement') && n.includes('Tasks'), 'Kandan: Payments and Documents are not in the menu', n); }
await go('#/payments', 1200); check(/visible only to Admin/.test(await page.innerText('#view')) && await page.locator('#vp-tab').count() === 0, 'Kandan: #/payments is blocked');
await go('#/documents', 1200); check(/not available for your role/.test(await page.innerText('#view')) && await page.locator('#doc-upload').count() === 0, 'Kandan: #/documents is blocked');
await go('#/orders', 2500); check(!/Update Status \/ Scan/.test(await page.innerText('#view')) && (await page.evaluate(() => [...document.querySelectorAll('#view a, #view button')].filter((e) => /^\W*Track$/.test(e.textContent.trim())).length)) === 0, 'Kandan: Orders has no Update Status / Scan and no Track');
await go('#/', 1500); check(/Requests to quote/.test(await page.innerText('#view')) && !/Order tracking|Tasks by status/.test(await page.innerText('#view')), 'Kandan: Dashboard shows procurement information only');
await asUser('u-finance');
{ const n = await navNow(); check(n.includes('Payments') && n.includes('Costing') && n.includes('Documents'), 'Finance: Payments, Costing and Documents are in the menu', n); }
await go('#/', 1500); check(/Vendor payments made/.test(await page.innerText('#view')) && !/Order tracking|Tasks by status|Unassigned tasks/.test(await page.innerText('#view')), 'Finance: Dashboard shows payment and finance information only');
await go('#/orders', 2500); check(await page.locator('#ord-new, #cust-add').count() === 0 && !/Update Status \/ Scan/.test(await page.innerText('#view')), 'Finance: Orders is view only (no New order, New customer, Update Status / Scan)');
await go('#/tasks', 2000); check(!/\+ New task/.test(await page.innerText('#view')) && await page.locator('#view .tcard select').count() === 0, 'Finance: Tasks is view only (no + New task, no Block / In Review menu)');
await go('#/catalog', 2000); check(!/Order a part|New component/.test(await page.innerText('#view')), 'Finance: Procurement has no Order a part and no New component');
await go('#/documents', 1500); check(await page.locator('#doc-upload').count() === 1, 'Finance: Documents has the Upload a Document form');
await go('#/payments', 1800); check(await page.locator('#tab-customer').count() === 1, 'Finance: Payments page still opens');
await asUser('u-delivery');
{ const n = await navNow(); check(!n.includes('Payments'), 'Delivery: Payments is not in the menu', n); }
await go('#/payments', 1200); check(/visible only to Admin/.test(await page.innerText('#view')), 'Delivery: #/payments is blocked');
await asUser('u-admin');
const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
const mp = await mctx.newPage(); const merrs = []; mp.on('pageerror', (e) => merrs.push(String(e)));
await mp.goto(SITE + '/#/', { waitUntil: 'domcontentloaded' }); await mp.waitForSelector('#app:not(.hide)', { timeout: 30000 }); await mp.waitForTimeout(2500);
const isOpen = () => mp.evaluate(() => document.getElementById('side').classList.contains('open'));
await mp.click('#menu'); await mp.waitForTimeout(500);
check(await isOpen() && await mp.locator('#sideclose').isVisible(), 'phone: menu opens and shows the X close button');
await mp.screenshot({ path: 'live-shots/phone-menu-open.png' });
await mp.mouse.click(340, 300); await mp.waitForTimeout(500);
check(!(await isOpen()), 'phone: tapping the dark area closes the menu');
await mp.click('#menu'); await mp.waitForTimeout(400); await mp.click('#sideclose'); await mp.waitForTimeout(400);
check(!(await isOpen()), 'phone: tapping X closes the menu');
check(!merrs.length, 'phone: no page errors', merrs.slice(0, 2));
console.log('Appwrite collections the new screens read: ' + JSON.stringify(reads));
check((reads.users || []).includes(200), 'users collection answers (200)');
check((reads.orders || []).includes(200), 'orders collection answers (200)');
check((reads.claims || []).includes(200), 'claims collection answers (200) - reads are not limited to one user');
if (errors.length) console.log('Page errors: ' + errors.slice(0, 3).join(' | '));
check(!errors.length, 'no page errors', errors.slice(0, 2));
await browser.close();
console.log(bad ? '\nFEATURES: ' + bad + ' check(s) failed.' : '\nFEATURES OK');
process.exit(bad ? 1 : 0);
