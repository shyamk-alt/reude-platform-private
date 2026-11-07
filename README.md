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

## Running it

This is a static site with no build step and no server code.

```bash
python3 -m http.server 8080
# open http://localhost:8080
```

It must be served over HTTP (not opened as a `file://` page) because it loads `seed.json`.

## Deploying

Import the repository into Vercel as a static project (framework preset: Other, no build command, output directory: root). `vercel.json` rewrites every path to `index.html`.

## Files

| File | Purpose |
|---|---|
| `index.html` | Application shell |
| `app.js` | Bundled and minified application code |
| `style.css` | Styles |
| `seed.json` | DynoX 20 baseline data (packed) |
| `api/redu.js` | Server function behind REDU AI (holds the API key) |
| `vercel.json` | Rewrite rule for Vercel |

## REDU AI assistant

The round **REDU AI** button (bottom right) opens an assistant that knows the whole platform. It can introduce the platform, track any order by ID (or the latest one), list what needs attention, overdue or blocked tasks, workload, late shipments, low stock, reimbursement claims and costs, and explain how to do each step.

- **Works with no key:** it answers straight from the platform data and shows a "Local" badge.
- **Full AI mode:** add one environment variable in Vercel (Project → Settings → Environment Variables), then redeploy. The badge changes to "AI on".
  - `GEMINI_API_KEY` for Google Gemini (default model `gemini-2.5-flash`),
  - `ANTHROPIC_API_KEY` for Claude (default model `claude-haiku-5-5`), or
  - `GROQ_API_KEY` for Groq (default model `llama-3.3-70b-versatile`).
  - Optional `REDU_MODEL` overrides the model name.
- The key stays on the server in `api/redu.js`. The browser only sends the question and a compact summary of the platform data.

## Live tracking

**Live tracking** shows each order through the 7 stages: what the platform does at the stage, who owns it, and the gate to the next stage. It refreshes every few seconds. When an order is delivered it is marked **SOLD**, with a link to where the product was available (set the link per product in Catalogue → Products).

Data is stored in each browser, so tracking is live for the browser or device that holds the orders. A shared database is needed for one tracking page to be visible to other people.

## Data and storage

All changes are kept in the browser (localStorage, with attachments in IndexedDB), so each browser has its own copy. **Admin → Data & backup** exports and restores a JSON backup and resets to the DynoX baseline. Sharing one live dataset across a team needs a shared database, which is not part of this version.

## Notes

- `app.js` is a generated bundle. The readable ES-module source is not in this repository.
- `seed.json` contains REUDE internal vendor and costing data. Keep this repository private.
