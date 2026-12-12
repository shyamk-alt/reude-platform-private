// lib/accept.js - who accepted an order (real name, user id, time) is kept in the Appwrite "orders" collection
// (columns accepted_by_name, accepted_by_id, accepted_at), so every device shows the same name.
//   accepted_at = "2026-12-12T07:40:00.000Z"  -> accepted
//   accepted_at = ""                          -> accept was undone (Pending)
//   accepted_at missing (null)                -> nothing saved yet (old order): the browser's own copy is kept
// Without Appwrite the app keeps working from this browser only.
import * as aw from '/lib/appwrite.js';

const COL = 'orders';
export const docId = (id) => String(id).replace(/[^A-Za-z0-9._-]/g, '_').replace(/^[^A-Za-z0-9]+/, 'o').slice(0, 36) || 'unique()';

// Map of orderId -> {state:'accepted', name, id, at} or {state:'undone'}; null when Appwrite cannot be reached.
export async function list() {
  try {
    const c = await aw.config(); if (!c || !c.configured) return null;
    const d = await aw.databases.listDocuments(c.databaseId, COL, [aw.Query.limit(500)]);
    const out = new Map();
    (d.documents || []).forEach((x) => {
      if (x.accepted_at) out.set(x.orderId, { state: 'accepted', name: x.accepted_by_name || 'Admin', id: x.accepted_by_id || '', at: x.accepted_at });
      else if (x.accepted_at === '') out.set(x.orderId, { state: 'undone' });
    });
    return out;
  } catch (e) { return null; }
}

// true = saved (or nothing to save because Appwrite is not set up), false = try again later
// (for example the order is not in Appwrite yet). rec = {name,id,at} to accept, null to undo.
export async function put(orderId, rec) {
  try {
    const c = await aw.config(); if (!c || !c.configured) return true;
    const data = rec
      ? { accepted_by_name: String(rec.name || 'Admin').slice(0, 120), accepted_by_id: String(rec.id || '').slice(0, 64), accepted_at: String(rec.at).slice(0, 40) }
      : { accepted_by_name: '', accepted_by_id: '', accepted_at: '' };
    await aw.databases.updateDocument(c.databaseId, COL, docId(orderId), data);
    return true;
  } catch (e) { return false; }
}
