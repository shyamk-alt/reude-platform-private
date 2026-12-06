'use strict';
// Public Appwrite settings for the browser (nothing secret: the Project ID is not a key).
// Vercel environment variables (names as in the Appwrite setup):
//   VITE_APPWRITE_ENDPOINT, VITE_APPWRITE_PROJECT_ID, VITE_APPWRITE_DATABASE_ID, VITE_APPWRITE_BUCKET_ID
// The same names without the VITE_ prefix also work.
module.exports = (req, res) => {
  const env = process.env, pick = (a, d) => String(env['VITE_' + a] || env[a] || d || '').trim();
  const endpoint = pick('APPWRITE_ENDPOINT', 'https://cloud.appwrite.io/v1').replace(/\/+$/, '');
  const projectId = pick('APPWRITE_PROJECT_ID', '');
  const databaseId = pick('APPWRITE_DATABASE_ID', 'reude_db');
  const bucketId = pick('APPWRITE_BUCKET_ID', 'team_files');
  const configured = !!projectId && !/paste|your project/i.test(projectId) && /^(https:\/\/|http:\/\/localhost)/.test(endpoint);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.statusCode = 200;
  res.end(JSON.stringify(configured ? { configured: true, endpoint, projectId, databaseId, bucketId } : { configured: false, endpoint, databaseId, bucketId }));
};
