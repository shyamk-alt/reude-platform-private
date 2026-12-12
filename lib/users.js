// lib/users.js - the people list changes (edit, add, remove) are kept in the Appwrite "users" collection, so every
// device sees them. One document per person (document id = user id). A removed person stays as a document with
// status "removed", so the built-in list of people cannot bring them back. Without Appwrite the app keeps working
// from this browser only.
import * as aw from '/lib/appwrite.js';

const COL = 'users';
export const docId = (id) => String(id).replace(/[^A-Za-z0-9._-]/g, '_').replace(/^[^A-Za-z0-9]+/, 'u').slice(0, 36);
const clean = (u, status) => ({
  userId: String(u.id).slice(0, 64), name: String(u.name || '-').slice(0, 120) || '-', title: String(u.title || '').slice(0, 160),
  role: String(u.role || 'Engineer').slice(0, 32), email: String(u.email || '').slice(0, 160), department: String(u.department || '').slice(0, 120), status,
});

// All saved people changes, or null when Appwrite cannot be reached (then nothing is changed on screen).
export async function list() {
  try {
    const c = await aw.config(); if (!c || !c.configured) return null;
    const d = await aw.databases.listDocuments(c.databaseId, COL, [aw.Query.limit(200)]);
    return (d.documents || []).map((x) => ({ id: x.userId || x.$id, name: x.name || '', title: x.title || '', role: x.role || 'Engineer', email: x.email || '', department: x.department || '', status: x.status === 'removed' ? 'removed' : 'active' }));
  } catch (e) { return null; }
}
// true = saved (or nothing to save because Appwrite is not set up), false = try again later.
async function put(u, status) {
  const c = await aw.config(); if (!c || !c.configured) return true;
  const data = clean(u, status);
  for (let i = 0; i < 3; i++) {
    try { await aw.databases.updateDocument(c.databaseId, COL, docId(u.id), data); return true; }
    catch (e) {
      if (!e || e.code !== 404) return false;
      try { await aw.databases.createDocument(c.databaseId, COL, docId(u.id), data); return true; }
      catch (e2) { if (!e2 || e2.code !== 409) return false; } // created at the same moment by another device: update it
    }
  }
  return false;
}
export const save = (u) => put(u, 'active');
export const remove = (u) => put(u, 'removed');
