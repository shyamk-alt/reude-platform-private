// appwrite/check-live.mjs - opens the LIVE website in a real browser (fresh profile, nothing cached) and checks that
// Orders and Live tracking show the 6 orders from Appwrite and no "Demo Mode" box. Changes nothing.
//   SITE=https://reude-platform.vercel.app node appwrite/check-live.mjs      (needs: npm i playwright-core, and Chrome)
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync } from 'node:fs';
const SITE = (process.env.SITE || 'https://reude-platform.vercel.app').replace(/\/+$/, '');
const exe = ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync);
if (!exe) { console.error('No Chrome found on this machine.'); process.exit(1); }
mkdirSync('live-shots', { recursive: true });
const IDS = ['REUDE101', 'REUDE102', 'REUDE103', 'REUDE104', 'REUDE105', 'REUDE106'];
let bad = 0; const check = (ok, msg) => { console.log((ok ? '  PASS  ' : '  FAIL  ') + msg); if (!ok) bad++; };
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await ctx.newPage();
const appwriteCalls = [];
page.on('response', (r) => { if (/\/databases\/[^/]+\/collections\/orders\/documents/.test(r.url())) appwriteCalls.push(r.request().method() + ' ' + r.status()); });
const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
const body = () => page.evaluate(() => document.body.innerText);

console.log('Orders page');
await page.goto(SITE + '/#/orders', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.trk-tbl tbody tr', { timeout: 30000 }).catch(() => {});
await page.waitForTimeout(2500);
let t = await body();
await page.screenshot({ path: 'live-shots/orders.png' });
check(!/Demo Mode/i.test(t), 'no "Demo Mode" box on Orders');
check(IDS.every((id) => t.includes(id)), 'Orders lists REUDE101 to REUDE106');
const kpis = await page.evaluate(() => [...document.querySelectorAll('.trk-kpis .kpi')].map((k) => (k.querySelector('.l')?.textContent || '') + '=' + (k.querySelector('.v')?.textContent || '')));
console.log('  KPIs: ' + kpis.join(' | '));
check(kpis.some((k) => { const m = /Total orders=(\d+)$/.exec(k); return m && +m[1] >= 6; }) && kpis.some((k) => /Revenue=₹[\d,]+$/.test(k)), 'Total orders is at least 6 and Revenue is shown (more orders may have been added)');

console.log('Live tracking page');
await page.goto(SITE + '/#/track', { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => /REUDE106/.test(document.body.innerText), null, { timeout: 30000 }).catch(() => {});
await page.waitForTimeout(1500);
t = await body();
await page.screenshot({ path: 'live-shots/tracking.png' });
check(!/Demo Mode/i.test(t), 'no "Demo Mode" box on Live tracking');
check(IDS.every((id) => t.includes(id)), 'Live tracking lists REUDE101 to REUDE106');

console.log('Where the orders came from');
console.log('  requests to Appwrite orders collection: ' + (appwriteCalls.join(', ') || 'none'));
check(appwriteCalls.some((c) => c === 'GET 200'), 'orders were read from Appwrite (HTTP 200), not from the browser');
if (errors.length) console.log('  page errors: ' + errors.slice(0, 3).join(' | '));
await browser.close();
console.log(bad ? '\nLIVE SITE NOT CLEAN: ' + bad + ' check(s) failed.' : '\nLIVE SITE CLEAN: no Demo Mode, 6 orders from Appwrite.');
process.exit(bad ? 1 : 0);
