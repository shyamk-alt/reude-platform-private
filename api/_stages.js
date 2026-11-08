var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/js/stages.js
var stages_exports = {};
__export(stages_exports, {
  GST_PCT: () => GST_PCT,
  PUBLIC_URL: () => PUBLIC_URL,
  STAGE_NAMES: () => STAGE_NAMES,
  STAGE_OWNERS: () => STAGE_OWNERS,
  contactName: () => contactName,
  delayInfo: () => delayInfo,
  delayText: () => delayText,
  driverUrl: () => driverUrl,
  fmtDT: () => fmtDT,
  fmtDay: () => fmtDay,
  invoiceTotals: () => invoiceTotals,
  invoiceUrl: () => invoiceUrl,
  isDelivered: () => isDelivered,
  istParts: () => istParts,
  milestone: () => milestone,
  milestoneLabel: () => milestoneLabel,
  stageMessage: () => stageMessage,
  stageRows: () => stageRows,
  taskMessage: () => taskMessage,
  taskUrl: () => taskUrl,
  trackUrl: () => trackUrl,
  upiLink: () => upiLink,
  validPhone: () => validPhone,
  waLink: () => waLink,
  waNumber: () => waNumber,
  workProgress: () => workProgress
});
module.exports = __toCommonJS(stages_exports);
var PUBLIC_URL = "https://reude-platform.vercel.app";
var STAGE_NAMES = ["PO Received", "Procurement Verified", "Tasks Assigned", "Components Tracked", "Assembly", "Testing / QA", "Delivered"];
var STAGE_OWNERS = ["Sales / Admin", "Procurement", "Project Supervisor", "Procurement / Stores", "Mechanical / Electronics", "Electronics / QC", "Dispatch / Admin"];
var WEIGHT = [0, 0.15, 0.3, 0.5, 0.7, 0.88, 1];
var isDelivered = (o) => !!(o && (o.delivered || o.trip && o.trip.status === "Delivered"));
var milestone = (o) => isDelivered(o) ? 8 : Math.max(1, Math.min(o.stage || 1, 7));
var milestoneLabel = (m) => m >= 8 ? "Delivered" : m === 7 ? "Ready for Dispatch" : STAGE_NAMES[Math.max(1, m) - 1];
var DAY = 864e5;
var dateMs = (s) => {
  if (!s) return NaN;
  const [y, m, d] = String(s).slice(0, 10).split("-").map(Number);
  return Date.UTC(y, m - 1, d);
};
var isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
function stageRows(o) {
  const m = milestone(o), delivered = isDelivered(o);
  const t0 = dateMs(o.createdAt || (o.createdTs || "").slice(0, 10));
  const endStr = o.forecastDate || o.committedDate || o.requiredDate;
  let t1 = dateMs(delivered ? o.delivered || o.trip && o.trip.deliveredAt || endStr : endStr);
  if (isNaN(t1) || !isNaN(t0) && t1 < t0) t1 = t0;
  const times = o.stageTimes || {};
  return STAGE_NAMES.map((name, i) => {
    const n = i + 1;
    const done = delivered ? true : n < m;
    const now = !delivered && n === m;
    let at = times[n] || null;
    if (n === 7 && delivered) at = o.deliveredAt || o.trip && o.trip.deliveredAt || o.delivered || at;
    const expected = isNaN(t0) ? null : isoDay(t0 + Math.round((t1 - t0) * WEIGHT[i] / DAY) * DAY);
    return { n, name, owner: STAGE_OWNERS[i], state: done ? "done" : now ? "now" : "wait", at, expected, sub: n === 7 && now ? "Ready for dispatch" : null };
  });
}
var trackUrl = (id) => `${PUBLIC_URL}/track/${encodeURIComponent(id)}`;
var taskUrl = (id, worker) => `${PUBLIC_URL}/task/${encodeURIComponent(id)}${worker ? "?w=" + encodeURIComponent(worker) : ""}`;
var driverUrl = (id) => `${PUBLIC_URL}/driver/${encodeURIComponent(id)}`;
var invoiceUrl = (id) => `${PUBLIC_URL}/invoice/${encodeURIComponent(id)}`;
function waNumber(phone) {
  let d = String(phone || "").replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  if (d.length === 10) d = "91" + d;
  return d.length >= 11 && d.length <= 15 ? d : "";
}
var validPhone = (p) => !!waNumber(p);
var waLink = (phone, text) => {
  const n = waNumber(phone);
  return n ? `https://wa.me/${n}?text=${encodeURIComponent(text)}` : "";
};
var contactName = (o) => (o.contactName || o.customer || "Customer").trim();
var stageMessage = (o) => `Hi ${contactName(o)}, Your REUDE order ${o.id} moved to ${milestoneLabel(milestone(o))}. Track here: ${trackUrl(o.id)}`;
var taskMessage = (t, orderId) => `Hi ${t.worker}, Your task ${t.name} for ${orderId} is ${String(t.status || "Pending").toLowerCase()} - Please update: ${taskUrl(orderId, t.worker)}`;
function delayInfo(t, nowMs = Date.now()) {
  if (!t || !t.expected) return null;
  const exp = Date.parse(t.expected);
  if (isNaN(exp)) return null;
  const end = t.status === "Done" ? Date.parse(t.doneAt || "") : nowMs;
  if (isNaN(end) || end <= exp) return null;
  const ms = end - exp, days = Math.floor(ms / DAY), hrs = Math.floor(ms / 36e5);
  const text = days >= 1 ? `${days} day${days > 1 ? "s" : ""}` : hrs >= 1 ? `${hrs} h` : `${Math.max(1, Math.floor(ms / 6e4))} min`;
  return { ms, text, done: t.status === "Done" };
}
var delayText = (t, nowMs) => {
  const d = delayInfo(t, nowMs);
  return d && !d.done ? `${t.name} delayed by ${d.text} - ${t.worker}` : null;
};
function workProgress(tasks) {
  const total = tasks.length, done = tasks.filter((t) => t.status === "Done").length;
  return { total, done, working: tasks.filter((t) => t.status === "Working").length, pct: total ? Math.round(done / total * 100) : 0 };
}
function upiLink({ vpa, name = "REUDE Technologies", amount, note = "" }) {
  if (!vpa) return "";
  const q = [["pa", vpa], ["pn", name], amount ? ["am", Number(amount).toFixed(2)] : null, ["cu", "INR"], note ? ["tn", note] : null].filter(Boolean);
  return "upi://pay?" + q.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");
}
var GST_PCT = 18;
function invoiceTotals(o, gstPct = GST_PCT) {
  const sub = o.unitPrice ? Math.round(o.unitPrice * o.qty * 100) / 100 : 0;
  const gst = Math.round(sub * gstPct) / 100;
  return { sub, gst, total: Math.round((sub + gst) * 100) / 100, gstPct };
}
var MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function istParts(v) {
  const d = new Date(typeof v === "number" ? v : Date.parse(v));
  if (isNaN(d)) return null;
  const x = new Date(d.getTime() + 330 * 6e4);
  const h = x.getUTCHours();
  return { d: x.getUTCDate(), mon: MON[x.getUTCMonth()], y: x.getUTCFullYear(), time: `${(h + 11) % 12 + 1}:${String(x.getUTCMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}` };
}
var fmtDT = (v) => {
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(v))) return fmtDay(v);
  const p = istParts(v);
  return p ? `${p.d} ${p.mon}, ${p.time}` : "\u2014";
};
var fmtDay = (v) => {
  if (!v) return "\u2014";
  const p = /^\d{4}-\d{2}-\d{2}$/.test(v) ? { d: +v.slice(8, 10), mon: MON[+v.slice(5, 7) - 1] } : istParts(v);
  return p ? `${p.d} ${p.mon}` : "\u2014";
};
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  GST_PCT,
  PUBLIC_URL,
  STAGE_NAMES,
  STAGE_OWNERS,
  contactName,
  delayInfo,
  delayText,
  driverUrl,
  fmtDT,
  fmtDay,
  invoiceTotals,
  invoiceUrl,
  isDelivered,
  istParts,
  milestone,
  milestoneLabel,
  stageMessage,
  stageRows,
  taskMessage,
  taskUrl,
  trackUrl,
  upiLink,
  validPhone,
  waLink,
  waNumber,
  workProgress
});
