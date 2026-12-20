// appwrite/check-alerts.mjs - opens the LIVE site in fresh Chrome profiles and walks the Alerts flow with a throw-away test user
// ("Alert check", id u-check, only in that browser): 5 alerts -> "Mark all read" -> 0 -> refresh -> still 0 -> a brand-new
// browser (nothing stored) -> still 0, because the read marks are saved in Appwrite (notification_reads). It never touches
// real people's alerts: the test user has its own read-marks document (r_u-check).
//   SITE=https://reude-platform.vercel.app node appwrite/check-alerts.mjs     (needs: npm i playwright-core, and Chrome)
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync } from 'node:fs';
const SITE = (process.env.SITE || 'https://reude-platform.vercel.app').replace(/\/+$/, '');
const exe = ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync);
if (!exe && !process.env.ALLOW_BUNDLED) { console.error('No Chrome found on this machine.'); process.exit(1); }
mkdirSync('live-shots', { recursive: true });
const RUN = Date.now().toString(36);
const KEYS = [1, 2, 3, 4, 5].map((i) => `chk:${RUN}:${i}`);
let bad = 0; const check = (ok, msg) => { console.log((ok ? '  PASS  ' : '  FAIL  ') + msg); if (!ok) bad++; };
const browser = await chromium.launch({ ...(exe ? { executablePath: exe } : {}), args: ['--no-sandbox'] });
const INJECT = (keys) => `(() => { try { const raw = localStorage.getItem('reude-platform-v1'); if (!raw) return; const st = JSON.parse(raw);
  st.users = st.users || []; if (!st.users.some((u) => u.id === 'u-check')) st.users.push({ id: 'u-check', name: 'Alert check', title: 'Test user', role: 'Engineer' });
  st.notifications = st.notifications || [];
  for (const k of ${JSON.stringify(keys)}) if (!st.notifications.some((n) => n.key === k)) st.notifications.unshift({ id: 'N-chk-' + Math.random().toString(36).slice(2, 8), ts: new Date().toISOString(), rule: null, sev: 'info', to: ['all'], title: 'Check alert ' + k.slice(-1), body: 'Added by the live check', link: '#/tasks', key: k, readBy: [] });
  localStorage.setItem('reude-platform-v1', JSON.stringify(st)); } catch (e) {} })();`;
const calls = [];
async function device(label, keys) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript(INJECT(keys));
  if (process.env.MOCK_STATE_DOWN) await ctx.route('**/api/state*', (r) => r.fulfill({ status: 503, contentType: 'application/json', body: '{}' })); // for a local copy; the live site answers 500 by itself
  const page = await ctx.newPage();
  page.on('response', (r) => { if (/\/collections\/notification_reads/.test(r.url())) calls.push(label + ' ' + r.request().method() + ' ' + r.status()); });
  const boot = async () => { await page.waitForSelector('#app:not(.hide)', { timeout: 30000 }); await page.waitForTimeout(3000); };
  const badge = async () => { const el = page.locator('#topright .alerts-pill .abadge'); return (await el.count()) ? parseInt((await el.first().innerText()).replace(/\D/g, ''), 10) : 0; };
  const asTest = async () => { await page.evaluate(() => sessionStorage.setItem('reude-preview-user', 'u-check')); await page.reload({ waitUntil: 'domcontentloaded' }); await boot(); };
  await page.goto(SITE + '/#/', { waitUntil: 'domcontentloaded' }); await boot();
  await page.reload({ waitUntil: 'domcontentloaded' }); await boot(); // second load: the first load stored the workspace, now the 5 test alerts are added
  await asTest();
  return { ctx, page, boot, badge, asTest };
}

console.log('1. Device A (fresh browser): 5 test alerts for the test user');
const A = await device('A', KEYS);
const n0 = await A.badge(); console.log('  top bar badge: ' + n0);
check(n0 >= 5, 'badge shows the 5 new alerts (' + n0 + ')');
const side = await A.page.innerText('#side'); check(!/Alerts & rules/.test(side), 'sidebar no longer lists Alerts & rules');
check(await A.page.locator('#topright .alerts-pill').isVisible(), 'Alerts & rules button is in the top bar');
check(/Check alert/.test(await A.page.innerText('#dash-alerts').catch(() => '')), 'Dashboard Alerts card lists the alerts');
await A.page.screenshot({ path: 'live-shots/alerts-1-before.png' });
console.log('2. "Mark all read"');
await A.page.goto(SITE + '/#/alerts', { waitUntil: 'domcontentloaded' }); await A.page.waitForTimeout(1500);
await A.page.click('button:has-text("Mark all read")'); await A.page.waitForTimeout(2500);
const n1 = await A.badge(); check(n1 === 0, 'badge is 0 right after Mark all read (' + n1 + ')');
await A.page.screenshot({ path: 'live-shots/alerts-2-after-mark.png' });
console.log('3. Refresh');
await A.page.reload({ waitUntil: 'domcontentloaded' }); await A.boot(); await A.page.waitForTimeout(1500);
const n2 = await A.badge(); check(n2 === 0, 'badge is still 0 after refresh (' + n2 + ')');
console.log('4. Device B (brand-new browser, nothing stored): same alerts come again');
const Bd = await device('B', KEYS);
await Bd.page.waitForTimeout(2500);
const n3 = await Bd.badge(); check(n3 === 0, 'new browser: badge is 0 because the marks come from Appwrite (' + n3 + ')');
await Bd.page.screenshot({ path: 'live-shots/alerts-3-new-device.png' });
console.log('5. A brand-new alert still counts');
const C = await device('C', [...KEYS, `chk:${RUN}:6`]); await C.page.waitForTimeout(2500);
const n4 = await C.badge(); check(n4 === 1, 'only the new alert is unread (' + n4 + ')');
console.log('Appwrite notification_reads requests: ' + (calls.join(', ') || 'none'));
check(calls.some((c) => /^A (POST|PATCH) 20[01]/.test(c)), 'the read marks were written to Appwrite');
await browser.close();
console.log(bad ? '\nALERTS NOT FIXED: ' + bad + ' check(s) failed.' : '\nALERTS OK: Mark all read stays at 0 after refresh and on a new browser.');
process.exit(bad ? 1 : 0);
