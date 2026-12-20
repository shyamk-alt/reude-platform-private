/* invoice.js - supplier invoice reader (AI), opened from the Invoices page. Standalone: it adds a menu item to the platform and opens a full-screen panel. app.js is not changed.
   Flow: upload -> AI reads the file (server) -> review screen (original left, editable fields right, live checks) -> Confirm / Reject.
   Confirm only updates the matched purchase lines and EMPTY vendor details. It never changes stock. All checks run on the server (/api/invoice). */
(function () {
  'use strict';
  var API = '/api/invoice', $ = function (s, r) { return (r || document).querySelector(s); };
  function h(tag, attrs) {
    var el = document.createElement(tag), kids = Array.prototype.slice.call(arguments, 2);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k]; if (v == null || v === false) return;
      if (k === 'class') el.className = v; else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k.slice(0, 2) === 'on' && typeof v === 'function') el.addEventListener(k.slice(2), v); else if (k === 'value') el.value = v;
      else if (k === 'disabled' || k === 'checked') el[k] = !!v; else el.setAttribute(k, v === true ? '' : v);
    });
    (function add(a) { a.forEach(function (c) { if (c == null || c === false) return; if (Array.isArray(c)) add(c); else el.appendChild(c.nodeType ? c : document.createTextNode(String(c))); }); })(kids);
    return el;
  }
  var inr = function (n) { return n == null || n === '' ? '-' : 'Rs ' + Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
  var nrm = function (s) { return String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]+/g, ''); };
  var CAN_UPLOAD = ['Admin', 'Procurement', 'Management', 'Engineer'], CAN_CONFIRM = ['Admin', 'Procurement', 'Management'];

  // ---------- shared data (vendors, purchase lines, components) from the shared workspace
  var ctx = { vendors: [], lines: [], comps: {}, users: [] }, auto = null, ai = null, drafts = [], cur = null, tab = 'upload', saved = [], root = null, body = null, busy = false;
  function who() {
    var id = null; try { var dev = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname); id = dev ? localStorage.getItem('reude-acting-user') : sessionStorage.getItem('reude-preview-user'); } catch (e) { /* ignore */ }
    var u = ctx.users.find(function (x) { return x.id === id; }) || { name: 'Admin', role: 'Admin' }; return { name: u.name, role: u.role };
  }
  function loadCtx() {
    return fetch('/api/state', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (j) {
      var s = j && j.state; if (!s) return;
      ctx.users = s.users || []; ctx.vendors = Array.isArray(s.vendors) ? s.vendors : []; ctx.lines = Array.isArray(s.lines) ? s.lines : [];
      ctx.comps = {}; (Array.isArray(s.components) ? s.components : []).forEach(function (c) { ctx.comps[c.id] = c; });
    }).catch(function () { /* matching just shows no suggestions */ });
  }

  // ---------- matching (hints only; unknown vendors / components are never created)
  function lev(a, b) { var m = a.length, n = b.length; if (!m) return n; if (!n) return m; var p = []; for (var j = 0; j <= n; j++) p[j] = j; for (var i = 1; i <= m; i++) { var c = [i]; for (j = 1; j <= n; j++) c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); p = c; } return p[n]; }
  var sim = function (a, b) { a = nrm(a); b = nrm(b); if (!a || !b) return 0; return 1 - lev(a, b) / Math.max(a.length, b.length); };
  function matchVendor(d) {
    var g = d.vendor.gstin, v = g && ctx.vendors.find(function (x) { return x.gstin && String(x.gstin).toUpperCase() === g; });
    if (v) return { v: v, how: 'GSTIN' };
    var best = null, nm = nrm(d.vendor.name), dom = nrm((d.vendor.email || '').split('@')[1] || d.vendor.website || '').replace(/com|in|co|example|test|www|https?/g, '');
    ctx.vendors.forEach(function (x) { var s = Math.max(sim(x.name, d.vendor.name), nm && nrm(x.name) && (nm.indexOf(nrm(x.name)) >= 0 || nrm(x.name).indexOf(nm) >= 0) ? 0.9 : 0, dom.length > 3 && nrm(x.name).indexOf(dom) >= 0 ? 0.85 : 0); if (s >= 0.8 && (!best || s > best.s)) best = { v: x, s: s }; });
    return best ? { v: best.v, how: 'name' } : null;
  }
  function suggest(it, vm) {
    var toks = String(it.description || '').split(/[\s,;()\/]+/).reduce(function (a, t) { return a.concat(t.split('-')); }, []).filter(function (t) { return t.length >= 5 && /\d/.test(t) && /[a-z]/i.test(t); }).map(nrm);
    var words = String(it.description || '').toLowerCase().split(/[^a-z]+/).filter(function (w) { return w.length >= 4; });
    var out = [];
    ctx.lines.forEach(function (ln) {
      if (/cancel/i.test(ln.status || '')) return;
      var c = ctx.comps[ln.componentId] || {}, hay = nrm([c.mpn, c.desc, ln.desc, ln.po, ln.componentId].join(' ')), part = toks.some(function (t) { return hay.indexOf(t) >= 0; });
      var wd = words.length ? words.filter(function (w) { return hay.indexOf(w) >= 0; }).length / words.length : 0, sc = (part ? 70 : 0) + wd * 30 + (vm && ln.vendorId === vm.v.id ? 15 : 0) + (ln.qty != null && it.qty === ln.qty ? 5 : 0);
      if (part || sc >= 45) out.push({ ln: ln, sc: sc, strong: part, c: c });
    });
    out.sort(function (a, b) { return b.sc - a.sc; }); return out.slice(0, 5);
  }
  var lineLabel = function (s) { return s.ln.id + ' - ' + (s.c.mpn || s.c.desc || s.ln.desc || s.ln.componentId || '') + ' - qty ' + s.ln.qty + (s.ln.invoiceNo ? ' - has invoice ' + s.ln.invoiceNo : '') + (s.strong ? '' : ' (weak hint)'); };

  // ---------- files: shrink big photos, then base64
  function prep(file) {
    return new Promise(function (res, rej) {
      var t = file.type || ''; if (!/^(image\/(png|jpe?g|webp)|application\/pdf)$/.test(t)) return rej(new Error('Only PDF, PNG, JPG or WEBP files can be read.'));
      if (t === 'application/pdf') return file.size > 3 * 1024 * 1024 ? rej(new Error('This PDF is bigger than 3 MB.')) : res(file);
      if (file.size < 1.4 * 1024 * 1024) return res(file);
      var url = URL.createObjectURL(file), img = new Image();
      img.onerror = function () { URL.revokeObjectURL(url); rej(new Error('This image could not be opened.')); };
      img.onload = function () {
        var sc = Math.min(1, 2400 / Math.max(img.width, img.height)), c = document.createElement('canvas'); c.width = Math.round(img.width * sc); c.height = Math.round(img.height * sc);
        var g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
        c.toBlob(function (b) { b ? res(b) : rej(new Error('This image could not be shrunk.')); }, 'image/jpeg', 0.85);
      }; img.src = url;
    });
  }
  function b64(blob) { return new Promise(function (res, rej) { var r = new FileReader(); r.onload = function () { res(String(r.result).split(',')[1] || ''); }; r.onerror = function () { rej(new Error('Could not read the file.')); }; r.readAsDataURL(blob); }); }
  function post(o) {
    o.by = who();
    return fetch(API, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(o) }).then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) { var e = new Error(j.error || ('Error ' + r.status)); e.issues = j.issues; throw e; } return j; }); });
  }

  // ---------- reading one file
  function addFiles(files) {
    if (!CAN_UPLOAD.includes(who().role)) return toast('The ' + who().role + ' role cannot upload invoices.', true);
    Array.prototype.forEach.call(files, function (f) {
      var d = { id: Math.random().toString(36).slice(2), name: f.name, status: 'reading', file: f, draft: null, issues: [], links: {}, fillVendor: false, waive: '', err: null };
      drafts.unshift(d); if (files.length === 1) auto = d; read(d);
    });
    render();
  }
  function read(d) {
    d.status = 'reading'; d.err = null; render();
    prep(d.file).then(function (blob) {
      d.blob = blob; d.url && URL.revokeObjectURL(d.url); d.url = URL.createObjectURL(blob);
      return b64(blob).then(function (data) { d.b64 = data; return post({ action: 'extract', name: d.name, data: data }); });
    }).then(function (j) {
      d.draft = j.draft; d.hash = j.hash; d.issues = j.issues; d.ai = j.ai; d.mime = j.mime; d.links = {}; automatch(d);
      d.status = d.issues.some(function (i) { return i.level === 'block'; }) ? 'blocked' : 'ready';
    }).catch(function (e) { d.status = 'error'; d.err = e.message; }).then(function () { if (d.draft && (cur === d || (auto === d && !cur && tab === 'upload'))) { auto = null; showReview(d); } else render(); });
  }
  function automatch(d) {
    var vm = matchVendor(d.draft); d.vm = vm; d.fillVendor = false;
    d.sug = d.draft.items.map(function (it) { return suggest(it, vm); });
    d.draft.items.forEach(function (it, i) { var s = d.sug[i][0]; if (s && s.strong && (vm || d.sug[i].length === 1)) d.links[i] = s.ln.id; });
  }

  // ---------- UI
  function toast(msg, bad) { var t = h('div', { class: 'inv-banner ' + (bad ? 'mock' : 'ro'), style: { position: 'fixed', bottom: '18px', left: '50%', transform: 'translateX(-50%)', zIndex: 9100, maxWidth: '90vw', boxShadow: '0 6px 24px rgba(0,0,0,.25)' } }, msg); document.body.appendChild(t); setTimeout(function () { t.remove(); }, bad ? 6000 : 3500); }
  function open() { if (root) return; root = h('div', { class: 'inv-ov inv', onclick: function (e) { if (e.target === root) close(); } }); document.body.appendChild(root); document.body.style.overflow = 'hidden'; loadCtx().then(render); fetch(API).then(function (r) { return r.json(); }).then(function (j) { ai = !!j.ai; render(); }).catch(function () { ai = false; render(); }); render(); }
  function close() { if (!root) return; root.remove(); root = null; document.body.style.overflow = ''; cur = null; }
  function loadSaved() { return fetch(API + '?list=1', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (j) { saved = j.invoices || []; }).catch(function () { saved = null; }); }
  function chip(t, c) { return h('span', { class: 'inv-chip' + (c ? ' ' + c : '') }, t); }

  function render() {
    if (!root) return; var me = who(), pn = h('div', { class: 'inv-pn' });
    pn.appendChild(h('div', { class: 'inv-hd' }, h('h2', null, 'Supplier invoice reader (AI)'), ai === null ? chip('checking...', 'g') : ai ? chip('AI reading ON') : chip('AI reading OFF', 'r'), h('span', { class: 'sp' }), h('span', { class: 'inv-me' }, 'Using the app as: ' + me.name + ' (' + me.role + ')'), h('button', { class: 'inv-x', onclick: close, 'aria-label': 'Close' }, '✕')));
    pn.appendChild(h('div', { class: 'inv-tabs' }, h('button', { class: 'inv-tab' + (tab === 'upload' ? ' on' : ''), onclick: function () { tab = 'upload'; cur = null; render(); } }, 'Upload & review' + (drafts.length ? ' (' + drafts.length + ')' : '')),
      h('button', { class: 'inv-tab' + (tab === 'all' ? ' on' : ''), onclick: function () { tab = 'all'; cur = null; saved = saved || []; render(); loadSaved().then(render); } }, 'All invoices' + (saved && saved.length ? ' (' + saved.length + ')' : ''))));
    body = h('div', { class: 'inv-bd' }); pn.appendChild(body); root.replaceChildren(pn);
    if (tab === 'all') return renderAll(); if (cur) return renderReview(); renderUpload();
  }

  function renderUpload() {
    var me = who(), can = CAN_UPLOAD.includes(me.role), inp = h('input', { type: 'file', accept: '.pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/*', multiple: true, style: { display: 'none' }, onchange: function () { addFiles(inp.files); } });
    if (ai === false) body.appendChild(h('div', { class: 'inv-banner mock' }, 'AI reading is not set up on this site (no AI key on the server). You can still type an invoice in by hand.'));
    else body.appendChild(h('div', { class: 'inv-banner ai' }, 'Upload an invoice (PDF, PNG, JPG, a phone photo). The AI reads it into a draft. Nothing is saved or changed until you press Confirm. Stock is never changed here: it changes only at goods receipt.'));
    if (!can) body.appendChild(h('div', { class: 'inv-banner mock' }, 'The ' + me.role + ' role cannot upload invoices. Switch "Using the app as" (left menu) to Admin, Procurement, Management or Engineer.'));
    var drop = h('div', { class: 'inv-drop' }, h('div', { style: { fontSize: '15px', marginBottom: '10px' } }, 'Drop invoice files here, or'), h('button', { class: 'inv-btn', disabled: !can, onclick: function () { inp.click(); } }, 'Choose files'), inp, h('div', { class: 'inv-muted', style: { marginTop: '8px' } }, 'PDF / PNG / JPG / WEBP, up to 3 MB each. Big photos are shrunk automatically. Several files at once are fine.'));
    ['dragover', 'dragenter'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.style.background = '#eef5ff'; }); });
    ['dragleave', 'drop'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.style.background = ''; }); });
    drop.addEventListener('drop', function (e) { if (e.dataTransfer && e.dataTransfer.files.length) addFiles(e.dataTransfer.files); });
    body.appendChild(h('div', { class: 'inv-card' }, drop));
    if (!drafts.length) return;
    var stc = { reading: ['reading...', 'g'], ready: ['ready', ''], blocked: ['needs attention', 'r'], error: ['could not read', 'r'], confirmed: ['confirmed', ''], rejected: ['rejected', 'g'] };
    body.appendChild(h('div', { class: 'inv-card' }, h('h3', null, 'This session'), h('div', { class: 'inv-scroll' }, h('table', { class: 'inv-list' }, h('thead', null, h('tr', null, ['File', 'Vendor', 'Invoice no', 'Total', 'Status', ''].map(function (x) { return h('th', null, x); }))),
      h('tbody', null, drafts.map(function (d) {
        var s = stc[d.status] || ['', 'g'], dr = d.draft;
        return h('tr', { class: d.draft ? 'clk' : '', onclick: function () { if (d.draft) showReview(d); } }, h('td', null, d.name), h('td', null, dr ? dr.vendor.name || '-' : ''), h('td', null, dr ? dr.invoiceNo || '-' : ''), h('td', null, dr ? inr(dr.grandTotal) : ''),
          h('td', null, chip(s[0], s[1]), d.err ? h('div', { class: 'inv-sug' }, d.err) : null), h('td', null, d.status === 'error' ? h('button', { class: 'inv-btn sec', onclick: function (e) { e.stopPropagation(); read(d); } }, 'Try again') : null));
      }))))));
  }
  function showReview(d) { tab = 'upload'; cur = d; render(); }

  // ----- review screen
  var gMsg = { ok: ['GSTIN OK', ''], format: ['wrong format', 'r'], check: ['check character wrong', 'r'], missing: ['not on invoice', 'w'] };
  function gstStatus(g) {
    if (!g) return 'missing'; if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(g)) return 'format';
    var A = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ', s = 0; for (var i = 0; i < 14; i++) { var v = A.indexOf(g[i]) * (i % 2 ? 2 : 1); s += Math.floor(v / 36) + (v % 36); } return A[(36 - (s % 36)) % 36] === g[14] ? 'ok' : 'check';
  }
  var timer = null, seq = 0;
  function changed() {
    var d = cur; if (!d) return; clearTimeout(timer);
    timer = setTimeout(function () {
      var my = ++seq; post({ action: 'validate', draft: d.draft, hash: d.hash }).then(function (j) { if (my !== seq || cur !== d) return; d.issues = j.issues; paintChecks(); }).catch(function () { /* keep old checks */ });
    }, 450);
  }
  var slot = {};
  function paintChecks() {
    var d = cur; if (!d || !slot.issues) return;
    var blocks = d.issues.filter(function (i) { return i.level === 'block'; }), hard = blocks.filter(function (i) { return !i.waivable; }), waivable = blocks.length && !hard.length, can = CAN_CONFIRM.includes(who().role);
    slot.issues.replaceChildren.apply(slot.issues, d.issues.length ? d.issues.map(function (i) { return h('li', { class: i.level }, h('div', null, h('b', null, i.level === 'block' ? 'Problem: ' : i.level === 'warn' ? 'Check: ' : 'Note: '), i.text)); }) : [h('li', { class: 'overridden' }, 'All checks passed: GSTIN, line maths, subtotal, tax and grand total agree.')]);
    slot.waive.style.display = waivable ? '' : 'none';
    var ok = can && !hard.length && (!blocks.length || d.waive.trim().length >= 5) && !busy;
    slot.confirm.disabled = !ok; slot.confirm.title = !can ? 'Your role cannot confirm' : hard.length ? 'Fix the problems first' : blocks.length && d.waive.trim().length < 5 ? 'Type a reason first' : '';
    slot.status.replaceChildren(hard.length ? chip('blocked', 'r') : blocks.length ? chip('differences: reason needed', 'w') : d.issues.some(function (i) { return i.level === 'warn'; }) ? chip('check the yellow fields', 'w') : chip('ready to confirm'));
    var g = gstStatus(d.draft.vendor.gstin); slot.gst.replaceChildren(chip(gMsg[g][0], gMsg[g][1]));
  }
  function low(words) { var u = (cur.draft.unclear || []).join(' ').toLowerCase(); return words.some(function (w) { return u.indexOf(w) >= 0; }); }
  function field(label, get, set, o) {
    o = o || {}; var i = h('input', { type: 'text', value: get() == null ? '' : get(), inputmode: o.num ? 'decimal' : null, class: (o.low ? 'low' : '') });
    i.addEventListener('input', function () { var v = i.value.trim(); set(o.num ? (v === '' ? null : (isNaN(parseFloat(v.replace(/,/g, ''))) ? null : parseFloat(v.replace(/,/g, '')))) : (v === '' ? null : (o.upper ? v.toUpperCase().replace(/\s+/g, '') : v))); changed(); });
    return h('div', { class: o.cls || '' }, h('label', null, label), i);
  }

  function renderReview() {
    var d = cur, dr = d.draft, vm = d.vm, can = CAN_CONFIRM.includes(who().role);
    body.appendChild(h('div', { class: 'inv-row', style: { marginBottom: '10px' } }, h('button', { class: 'inv-btn sec', onclick: function () { cur = null; render(); } }, '← Back to list'), h('b', null, d.name), h('span', { class: 'inv-muted' }, d.ai ? 'read by ' + d.ai.provider + ' / ' + d.ai.model + ' in ' + (d.ai.ms / 1000).toFixed(1) + ' s' : '')));
    if (!can) body.appendChild(h('div', { class: 'inv-banner mock' }, 'The ' + who().role + ' role can look but cannot confirm or reject. Switch "Using the app as" to Admin, Procurement or Management.'));
    var prev = h('div', { class: 'inv-prev' }, d.url ? (d.mime === 'application/pdf' ? h('iframe', { src: d.url, title: 'Invoice' }) : h('img', { src: d.url, alt: 'Invoice' })) : h('div', { class: 'inv-muted' }, 'No preview'));
    var f = h('div', { class: 'inv-card' }, h('h3', null, 'Vendor and invoice'), h('div', { class: 'inv-f' },
      field('Vendor name', function () { return dr.vendor.name; }, function (v) { dr.vendor.name = v; }, { cls: 'w2', low: low(['vendor name', 'vendor']) }),
      (function () { slot.gst = h('div', { style: { marginTop: '3px' } }); var x = field('Vendor GSTIN', function () { return dr.vendor.gstin; }, function (v) { dr.vendor.gstin = v; }, { upper: true, low: low(['gstin']) }); x.appendChild(slot.gst); return x; })(),
      field('Invoice number', function () { return dr.invoiceNo; }, function (v) { dr.invoiceNo = v; }, { low: low(['invoice no', 'invoice number']) }), field('Invoice date (YYYY-MM-DD)', function () { return dr.invoiceDate; }, function (v) { dr.invoiceDate = v; }, { low: low(['date']) }), field('Due date', function () { return dr.dueDate; }, function (v) { dr.dueDate = v; }),
      field('PO reference', function () { return dr.poRef; }, function (v) { dr.poRef = v; }), field('Vendor phone', function () { return dr.vendor.phone; }, function (v) { dr.vendor.phone = v; }), field('Vendor email', function () { return dr.vendor.email; }, function (v) { dr.vendor.email = v; }),
      field('Vendor address', function () { return dr.vendor.address; }, function (v) { dr.vendor.address = v; }, { cls: 'w2' }), field('Vendor website', function () { return dr.vendor.website; }, function (v) { dr.vendor.website = v; }),
      field('Bill-to name', function () { return dr.buyer.name; }, function (v) { dr.buyer.name = v; }, { cls: 'w2' }), field('Bill-to GSTIN', function () { return dr.buyer.gstin; }, function (v) { dr.buyer.gstin = v; }, { upper: true })),
      h('div', { class: 'inv-row', style: { marginTop: '10px' } }, vm ? chip('Vendor in the platform: ' + vm.v.name + ' (matched by ' + vm.how + ')', vm.how === 'GSTIN' ? '' : 'w') : chip('Vendor is not in the platform vendor list. Nothing will be created.', 'w')));
    // items
    var tb = h('tbody', null);
    dr.items.forEach(function (it, i) {
      var sg = (d.sug && d.sug[i]) || [], sel = h('select', { onchange: function () { if (sel.value) d.links[i] = sel.value; else delete d.links[i]; paintQty(); } }, h('option', { value: '' }, sg.length ? '- not linked -' : '- no matching purchase line -'), sg.map(function (s) { return h('option', { value: s.ln.id, selected: d.links[i] === s.ln.id }, lineLabel(s)); }));
      var qn = h('div', { class: 'inv-sug' });
      function paintQty() { var ln = d.links[i] && ctx.lines.find(function (x) { return x.id === d.links[i]; }); qn.textContent = ln && it.qty != null && ln.qty != null && ln.qty !== it.qty ? 'Billed ' + it.qty + ', ordered ' + ln.qty + ' - please check.' : ''; qn.style.color = '#8a5a00'; }
      var num = function (k) { var x = h('input', { type: 'text', inputmode: 'decimal', value: it[k] == null ? '' : it[k] }); x.addEventListener('input', function () { var v = parseFloat(x.value.replace(/,/g, '')); it[k] = isNaN(v) ? null : v; if (k === 'qty') paintQty(); changed(); }); return h('td', { class: 'n' }, x); };
      var ds = h('input', { type: 'text', value: it.description || '' }); ds.addEventListener('input', function () { it.description = ds.value; });
      tb.appendChild(h('tr', null, h('td', null, i + 1), h('td', { style: { minWidth: '190px' } }, ds), num('qty'), num('rate'), num('amount'), num('gstPct'), num('tax'), h('td', { style: { minWidth: '210px' } }, sel, qn))); paintQty();
    });
    var tot = function (k, label) { var x = h('input', { type: 'text', inputmode: 'decimal', value: dr[k] == null ? '' : dr[k] }); x.addEventListener('input', function () { var v = parseFloat(x.value.replace(/,/g, '')); dr[k] = isNaN(v) ? null : v; changed(); }); return h('div', null, h('label', null, label), x); };
    var items = h('div', { class: 'inv-card' }, h('h3', null, 'Item lines (' + dr.items.length + ')'), h('div', { class: 'inv-scroll' }, h('table', { class: 'inv-tb' }, h('thead', null, h('tr', null, ['#', 'Description', 'Qty', 'Rate', 'Amount', 'GST %', 'Tax', 'Purchase line it belongs to'].map(function (x) { return h('th', null, x); }))), tb)),
      h('div', { class: 'inv-f', style: { marginTop: '12px' } }, tot('subtotal', 'Subtotal'), tot('totalTax', 'Total tax'), tot('grandTotal', 'Grand total')));
    // checks + actions
    slot.issues = h('ul', { class: 'inv-is' }); slot.status = h('span'); slot.waive = h('div', { style: { margin: '8px 0', display: 'none' } }, h('label', { class: 'inv-muted' }, 'Reason for accepting the differences (at least 5 characters):'), (function () { var t = h('input', { type: 'text', value: d.waive, placeholder: 'e.g. vendor will send a corrected invoice, differences agreed on phone' }); t.addEventListener('input', function () { d.waive = t.value; paintChecks(); }); return t; })());
    var empties = vm ? ['gstin', 'address', 'phone', 'email', 'website'].filter(function (k) { return !vm.v[k] && dr.vendor[k]; }) : [];
    slot.confirm = h('button', { class: 'inv-btn', onclick: confirm }, 'Confirm and update purchase lines');
    var act = h('div', { class: 'inv-card' }, h('div', { class: 'inv-row' }, h('h3', { style: { margin: 0 } }, 'Checks'), slot.status), h('div', { style: { height: '8px' } }), slot.issues, slot.waive,
      empties.length ? h('label', { class: 'inv-row', style: { margin: '6px 0' } }, (function () { var c = h('input', { type: 'checkbox', style: { width: 'auto' }, checked: d.fillVendor }); c.addEventListener('change', function () { d.fillVendor = c.checked; }); return c; })(), h('span', null, 'Fill the vendor\'s empty details from this invoice (' + empties.join(', ') + ')')) : null,
      h('div', { class: 'inv-muted', style: { margin: '6px 0 10px' } }, 'Confirm updates only the linked purchase lines (invoice number, GST bill, GST amount). It never changes stock, receipts or movements.'),
      h('div', { class: 'inv-row' }, slot.confirm, h('button', { class: 'inv-btn red', disabled: !can, onclick: reject }, 'Reject'), h('button', { class: 'inv-btn sec', onclick: function () { read(d); } }, 'Read again')));
    body.appendChild(h('div', { class: 'inv-grid' }, h('div', null, prev), h('div', null, f, items, act))); paintChecks();
  }
  function done(msg) { cur.status = 'confirmed'; toast(msg); var d = cur; cur = null; drafts = drafts.filter(function (x) { return x !== d; }); loadCtx(); saved = null; render(); }
  function confirm() {
    var d = cur; if (!d || busy) return; busy = true; slot.confirm.disabled = true; slot.confirm.textContent = 'Saving...';
    var links = Object.keys(d.links).map(function (k) { return { item: +k, lineId: d.links[k] }; });
    post({ action: 'confirm', draft: d.draft, hash: d.hash, name: d.name, data: d.b64, links: links, fillVendor: d.fillVendor, vendorId: d.vm ? d.vm.v.id : null, waive: d.waive, ai: d.ai })
      .then(function (j) { busy = false; done('Invoice ' + d.draft.invoiceNo + ' confirmed. ' + j.linked + ' purchase line(s) updated' + (j.filledVendor && j.filledVendor.length ? ', vendor details filled' : '') + '.' + (j.note ? ' ' + j.note : '')); })
      .catch(function (e) { busy = false; if (slot.confirm) slot.confirm.textContent = 'Confirm and update purchase lines'; if (e.issues) d.issues = e.issues; toast(e.message, true); if (cur === d) paintChecks(); });
  }
  function reject() {
    var d = cur, r = window.prompt('Why is this invoice rejected? (short reason)'); if (r == null) return; if (r.trim().length < 3) return toast('Please type a short reason.', true);
    post({ action: 'reject', draft: d.draft, hash: d.hash, name: d.name, data: d.b64, reason: r, ai: d.ai }).then(function () { cur = null; drafts = drafts.filter(function (x) { return x !== d; }); saved = null; toast('Invoice rejected and saved.'); render(); }).catch(function (e) { toast(e.message, true); });
  }

  // ----- all saved invoices
  function renderAll() {
    if (saved === null) return body.appendChild(h('div', { class: 'inv-banner mock' }, 'Could not load the saved invoices right now.'));
    if (!saved.length) return body.appendChild(h('div', { class: 'inv-card' }, h('div', { class: 'inv-muted' }, 'No invoice has been confirmed or rejected yet.')));
    body.appendChild(h('div', { class: 'inv-card' }, h('div', { class: 'inv-scroll' }, h('table', { class: 'inv-list' }, h('thead', null, h('tr', null, ['Saved', 'Invoice no', 'Vendor', 'Date', 'Total', 'Lines', 'Status', 'By', 'File'].map(function (x) { return h('th', null, x); }))),
      h('tbody', null, saved.map(function (r) {
        return h('tr', null, h('td', null, new Date(r.ts).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })), h('td', null, r.invoiceNo || '-'), h('td', null, r.vendorName || '-', r.vendorGstin ? h('div', { class: 'inv-sug' }, r.vendorGstin) : null), h('td', null, r.invoiceDate || '-'), h('td', null, inr(r.grandTotal)),
          h('td', null, r.status === 'confirmed' ? (r.links || []).length + ' linked' : '-'), h('td', null, chip(r.status, r.status === 'confirmed' ? '' : 'g'), r.waiver ? h('div', { class: 'inv-sug' }, 'accepted with differences: ' + r.waiver.reason) : null, r.reason ? h('div', { class: 'inv-sug' }, r.reason) : null),
          h('td', null, (r.by && r.by.name || '') + (r.by && r.by.role ? ' (' + r.by.role + ')' : '')), h('td', null, r.hasFile ? h('a', { href: API + '?file=' + encodeURIComponent(r.id), target: '_blank', rel: 'noopener' }, 'Open') : '-'));
      }))))));
  }

  // ---------- menu item (the platform rebuilds its menu on every page change, so we put ours back)
  function nav() {
    return; /* the Invoices and Documents menu items are built by app.js now */
    var n = $('#nav'); if (!n || n.querySelector('.inv-navlink')) return;
    var a = h('a', { href: '#', class: 'inv-navlink', onclick: function (e) { e.preventDefault(); var s = $('#side'); if (s) s.classList.remove('open'); open(); } }, h('span', { class: 'ic' }, '🧾'), 'Documents', h('span', { class: 'inv-nav-new' }, 'NEW'));
    var p = n.querySelector('a[href="#/procurement"]'); if (p && p.nextSibling) n.insertBefore(a, p.nextSibling); else n.appendChild(a);
  }
  window.addEventListener('reude-open-invoices', function () { open(); });
  function boot() { nav(); var n = $('#nav'); if (n) new MutationObserver(nav).observe(n, { childList: true }); else setTimeout(boot, 400); }
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && root) close(); });
  if (/^\/(track|task|driver|shop|invoice)(\/|$)/.test(location.pathname)) return;   // public pages have no menu
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
  window.reudeInvoices = { open: open };
})();
