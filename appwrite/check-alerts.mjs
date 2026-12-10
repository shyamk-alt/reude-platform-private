// appwrite/check-alerts.mjs - opens the LIVE site in a fresh Chrome and walks the Alerts flow:
// badge -> "Mark all read" -> badge -> refresh -> badge (and again after a longer wait). Changes nothing on the server side
// except the read marks of that throw-away browser profile.
//   SITE=https://reude-platform.vercel.app node appwrite/check-alerts.mjs     (needs: npm i playwright-core, and Chrome)
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync } from 'node:fs';
const SITE = (process.env.SITE || 'https://reude-platform.vercel.app').replace(/\/+$/, '');
const exe = ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync);
if (!exe) { console.error('No Chrome found on this machine.'); process.exit(1); }
mkdirSync('live-shots', { recursive: true });
let bad = 0; const check = (ok, msg) => { console.log((ok ? '  PASS  ' : '  FAIL  ') + msg); if (!ok) bad++; };
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await ctx.newPage();
const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
const calls = []; page.on('response', (r) => { if (/\/api\/state|\/collections\/notification_reads/.test(r.url())) calls.push(r.request().method() + ' ' + r.url().replace(SITE, '').replace(/^https?:\/\/[^/]+/, '') .slice(0, 80) + ' ' + r.status()); });
const badge = () => page.evaluate(() => { const a = [...document.querySelectorAll('#nav a')].find((e) => /Alerts/.test(e.innerText)); return a ? a.innerText.replace(/\s+/g, ' ').trim() : null; });
const digits = (t) => (t || '').replace(/\D/g, '');
const boot = async () => { await page.waitForSelector('#app:not(.hide)', { timeout: 30000 }); await page.waitForTimeout(3500); };
const dump = async (label) => {
  const d = await page.evaluate(() => {
    const out = { keys: Object.keys(localStorage), read: {} };
    for (const k of out.keys) if (/^reude-read/.test(k)) out.read[k] = (localStorage.getItem(k) || '').slice(0, 200);
    try { const st = JSON.parse(localStorage.getItem('reude-platform-v1') || '{}'); out.notes = (st.notifications || []).map((n) => (n.id + '|' + (n.key || '') + '|' + (n.readBy || []).length)); } catch (e) { out.notes = ['parse error']; }
    return out;
  });
  console.log('  [' + label + '] storage keys: ' + d.keys.join(', ') + '\n  [' + label + '] read sets: ' + JSON.stringify(d.read) + '\n  [' + label + '] notifications (id|key|readBy count): ' + d.notes.join('  '));
};

console.log('1. First visit (fresh browser)');
await page.goto(SITE + '/#/alerts', { waitUntil: 'domcontentloaded' }); await boot();
const first = await badge(); console.log('  sidebar: ' + first);
const rows = await page.evaluate(() => [...document.querySelectorAll('ul.feed li')].map((li) => li.innerText.replace(/\s+/g, ' ').slice(0, 90)));
console.log('  notifications on the page (' + rows.length + '):'); rows.forEach((r) => console.log('    - ' + r));
await dump('first visit');
check(digits(first) !== '', 'badge shows a number at first (' + first + ')');
await page.screenshot({ path: 'live-shots/alerts-1-before.png' });

console.log('2. Tap "Mark all read"');
await page.click('button:has-text("Mark all read")'); await page.waitForTimeout(1500);
const after = await badge(); console.log('  sidebar: ' + after);
check(digits(after) === '', 'badge is empty right after Mark all read');
await page.screenshot({ path: 'live-shots/alerts-2-after-mark.png' });

console.log('3. Refresh');
await page.reload({ waitUntil: 'domcontentloaded' }); await boot();
const r1 = await badge(); console.log('  sidebar: ' + r1); await dump('after refresh');
check(digits(r1) === '', 'badge is still empty after refresh');
console.log('4. Wait 40 s (shared-state sync), refresh again');
await page.waitForTimeout(40000);
await page.reload({ waitUntil: 'domcontentloaded' }); await boot();
const r2 = await badge(); console.log('  sidebar: ' + r2); await dump('after 40 s + refresh');
check(digits(r2) === '', 'badge is still empty after 40 s and another refresh');
await page.screenshot({ path: 'live-shots/alerts-3-after-refresh.png' });
console.log('5. Another page, then back');
await page.goto(SITE + '/#/orders', { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(2500);
const r3 = await badge(); console.log('  sidebar on Orders: ' + r3);
check(digits(r3) === '', 'badge is empty on another page');
console.log('Requests seen: ' + (calls.join('\n  ') || 'none'));
if (errors.length) console.log('Page errors: ' + errors.slice(0, 3).join(' | '));
await browser.close();
console.log(bad ? '\nALERTS NOT FIXED: ' + bad + ' check(s) failed.' : '\nALERTS OK: Mark all read stays at 0 after refresh.');
process.exit(bad ? 1 : 0);
