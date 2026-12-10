# REUDE Order-to-Delivery Platform

Internal manufacturing platform for REUDE Technologies, built from the feature specification *RDX-PFS-2026-01* with the DynoX 20 project workbook as its starting data.

A customer order becomes a project. The platform works out what has to be bought, raises the purchase requests, generates the tasks, and follows the order through assembly, testing and dispatch.

## What it does

| Stage | What the platform handles |
|---|---|
| 1. PO received | Order record linked to a product BOM; stock reserved; shortages listed |
| 2. Procurement verified | Draft purchase requests, quotes, approvals (CTO above ₹10,000), purchase orders |
| 3. Tasks assigned | Tasks generated from the product work-breakdown template; owners assigned from the Tasks tab |
| 4. Components tracked | Shipments, goods receipt, inspection, stock, GST bills, reimbursement claims |
| 5. Assembly | Kit issue by pick list, digital traveller, serial numbers, deviations |
| 6. Testing and calibration | Test checklist, calibration factors, firmware/software versions, QC pass or fail, certificate |
| 7. Product delivery | Pre-dispatch checklist, packing list, dispatch, customer sign-off, estimate vs actual cost |

Fourteen automation rules run in the background (BOM explosion, draft requests, CTO routing, task generation, goods receipt, late shipments, at-risk orders, low stock, escalation, kit release, QC failure, dispatch enable, reimbursement claims, cost close). The **Alerts & rules** page lists them with how often each has fired.

## Previous project baseline

The DynoX 20 workbook (`DYNOX_20KG.xlsx`) is loaded as a read-only previous project: 41 tasks, 192 purchase lines, 22 vendors, a 139-line BOM and a stock list. The **Previous projects** page shows a data-quality report of what was corrected on import and a mapping from each workbook sheet to the platform.

## Roles

Admin, Procurement, Engineer, QC and Management. Use **Acting as** in the sidebar to switch user and see what each role can do.

## Live features (no login)

| Page | What it is |
|---|---|
| `/` | Internal app: orders, procurement, tasks, stores, costing. Data is shared on every device (Vercel Blob). |
| `/track/ORD-0001` | Customer tracking: 7-stage progress bar with date and time, expected date, build progress, photos, live map, UPI payment, invoice, rating |
| `/task/ORD-0001?w=Name` | Worker page: only that worker's tasks, Start and Mark Done with one photo |
| `/driver/ORD-0001` | Driver page: shares live GPS every 20 seconds (OpenStreetMap) |
| `/shop` | Public website: products, reviews, request a quote, track box |
| `/invoice/ORD-0001` | Printable invoice (print to PDF) |

Roles are shown as Admin, Engineer, Worker or Customer. No personal names are stored or shown anywhere.

## How it is built

- `index.html`, `app.js`, `style.css`, `seed.json`: the static app (one bundle for the internal app and the public pages).
- `api/state.js`: shared database (private Vercel Blob with ETag compare-and-swap, 3-way merge on the client).
- `api/public.js`: sanitised views and actions for customers, workers and drivers.
- `api/redu.js`: REUDE AI. Groq `llama-3.3-70b-versatile`, streamed, `max_tokens` 500, temperature 0.7. Platform questions send live order data with the question.
- `api/notify.js`, `api/_mail.js`: automatic customer email (Resend) when an order reaches a new stage.
- `api/_stages.js`: generated from the shared stage logic so screens and emails always agree.

Environment variables (Vercel): `GROQ_API_KEY`, `RESEND_API_KEY`, `BLOB_READ_WRITE_TOKEN` (set by the Blob store). Optional: `RESEND_FROM`, `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_ID`.

## Deploying

Pushing to `main` does not deploy by itself. Create a deployment from the Vercel project `reude-platform` for the new commit.

## Messages (WhatsApp + email)
- Email (Resend): `RESEND_API_KEY` (set). Sender shows as "REUDE Technologies". Until a domain is verified in Resend, set `RESEND_FROM` once you own a domain; with the test sender, mail reaches only the Resend account owner.
- Automatic WhatsApp (optional, WhatsApp Cloud API): `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_ID` (and `WHATSAPP_TEMPLATE` for an approved one-variable template). Without them the green wa.me buttons still work.
- Admin → Settings has ON/OFF switches and Send Test Email / Send Test WhatsApp buttons.

## Appwrite (orders, tracking and Team Storage)
- The app talks to Appwrite through `lib/appwrite.js` (REST, same shape as the Appwrite Web SDK: Client, Databases, Storage). `lib/tracking.js` keeps the one central order list.
- Settings come from `/api/config` (Vercel env): `VITE_APPWRITE_ENDPOINT` (https://cloud.appwrite.io/v1), `VITE_APPWRITE_PROJECT_ID`, `VITE_APPWRITE_DATABASE_ID` (reude_db), `VITE_APPWRITE_BUCKET_ID` (team_files). Nothing secret is used in the browser.
- One-time setup: `APPWRITE_PROJECT_ID=... APPWRITE_API_KEY=... node appwrite/setup.mjs` creates database `reude_db`, collections `orders`, `tasks`, `inventory`, `payments`, bucket `team_files` (10 MB, jpg/png/pdf/doc/docx/xlsx/csv) and 6 demo orders. Then add the Web platform `reude-platform.vercel.app` in the Appwrite console and set the env vars above.
- No terminal needed: add the key as GitHub secret `APPWRITE_API_KEY`, then GitHub > Actions > "Appwrite setup" > Run workflow (`.github/workflows/appwrite-setup.yml`). It runs `appwrite/setup.mjs` (reuses anything that already exists), if ticked `appwrite/clear-inventory.mjs`, then `appwrite/verify.mjs` and a live-site check (`appwrite/check-live.mjs`) (deletes every document in the `inventory` collection, keeps the collection).
- Inventory: the site starts with no stock items. `seed.json` has `stock: {}` and every minimum level 0; `settings.invCleared` marks the one-time clean-up (`Ci()` in `app.js`) that empties older saved copies once.
- Without a Project ID the whole site runs in Demo Mode. Orders and Live tracking keep 6 orders in the browser. Team Storage shows a blue note "Demo Mode - Upload will work after setup" and keeps uploaded files in the browser (localStorage, 2 MB per file, 3 MB in all). Once `VITE_APPWRITE_PROJECT_ID` is set on Vercel and the site is redeployed, uploads go to the Appwrite bucket instead; files added in Demo Mode stay in that browser only and are not copied over. If the Project ID is set and Appwrite fails, Team Storage shows a red message with what Appwrite said and a Retry button (the last known file names stay visible). Orders and Live tracking switch to demo orders with a blue note if the orders collection cannot be reached.
- Vercel variable names: `VITE_APPWRITE_PROJECT_ID` (required), `VITE_APPWRITE_ENDPOINT` (the project region, for example https://nyc.cloud.appwrite.io/v1), `VITE_APPWRITE_BUCKET_ID` (the bucket ID, not its name), `VITE_APPWRITE_DATABASE_ID` (default reude_db, only for Orders and Live tracking). Team Storage uses the real bucket whenever the Project ID is set and shows Appwrite's own error message if a call fails; the Appwrite Web platform `reude-platform.vercel.app` and bucket permissions for the role Any (Create, Read, Update, Delete, File security off) must be set in the Appwrite console.
- Order status flow: Placed, Packed, Shipped, Out for Delivery, Delivered. "Update Status / Scan" on the Orders page writes the next step to the `orders` collection; Live tracking reads the same documents and refreshes by itself.
- Accepting an order is stored on the order in the shared workspace (no database function needed).
