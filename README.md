# CridoSales

Sales and debt tracking for small and medium businesses in Nigeria.

CridoSales is a dependency-free, offline-first web app. Records are stored in the
browser on the device, there are no accounts and no network calls. It can be
installed as a PWA and used without a connection.

## What ships in v2

- **Cash and credit sales** with customer names, timestamps and receipts.
- **Debtors and balances** that aggregate every credit sale and payment,
  case-insensitively.
- **Payment recording** with hard over-payment protection.
- **Integrity rules** that block edits/deletes which would leave a customer's
  payments larger than their credit, and block renaming a customer who has
  payments recorded.
- **Monthly reports** with sales, credit, cash, payments, top items and top
  debtors.
- **Customer statements** that can be shared or copied, including business
  details and the outstanding balance.
- **Business details** (name, phone, address) printed on receipts and statements.
- **Backups**: versioned JSON export/import with strict validation, a one-step
  undo snapshot, and a raw recovery copy if saved data is ever corrupt.
- **CSV export** for accounting/spreadsheet workflows.
- **PWA**: installable, offline app shell, update prompt.
- **Accessibility**: labelled fields, keyboard support, modal focus traps,
  visible focus, reduced-motion support, and accessible status messages.
- **Resilience**: legacy data migration, storage-full/blocked-storage banners,
  in-memory fallback, and validation of every stored record.
- **Tests**: 19 core-logic tests plus an end-to-end browser suite covering the
  UI, integrity rules, migration, recovery, print styles and offline loading.

## Quick start

Requirements: a modern browser. Node 18+ is only needed for the local server
and tests.

```bash
npm start
```

Open <http://127.0.0.1:8080>.

You can also open `index.html` directly from the file system for basic use.
Service-worker install/offline behaviour requires HTTP(S) or localhost, so use
`npm start` or a static host when you want the PWA features.

Any static host works (GitHub Pages, Netlify, Cloudflare Pages, Vercel, etc.):
upload the files to the site root and enable HTTPS. No server-side code or
build step is required. Make sure `.webmanifest` is served as
`application/manifest+json` and JavaScript/CSS as their normal MIME types.

### Deploying an update

The service worker caches the app shell. Bump `CACHE_VERSION` in `sw.js` on every
deploy so the browser installs the new worker. The app shows a **Reload** prompt
when a newer version is waiting.

## Using it

1. Add your business name/phone/address under **Business details**.
2. Record **Cash sales** and **Credit sales**. Credit sales require a customer
   name and create an outstanding balance.
3. Record payments from the debtor list or the payment form. The datalist shows
   known debtors. Over-payments are rejected.
4. Open a debtor to see their credit sales and payments, or **Share statement**.
5. Open a sale for a receipt. Print/save PDF uses the browser's print dialog;
   print output contains only the receipt.
6. Use **Monthly report** to review a month and its top items/debtors.
7. Back up regularly with **Download backup**. **Restore backup** replaces data
   and keeps a one-step **Undo last restore** snapshot. **Export CSV** produces
   a spreadsheet-friendly file.

Backups contain all sales, payments and business details. Treat them as
sensitive financial data and store them somewhere safe.

## Data integrity and privacy

- Data is stored locally under the `crido.v2.data` key. Legacy `crido_sales` /
  `crido_payments` keys are migrated once and then removed.
- No data is sent to a server or third party. There are no analytics or
  external scripts.
- Clearing browser/site data deletes the app's data. Export backups if that
  data matters.
- Amounts are stored with two-decimal precision and rounded for display.
- Records are validated when loaded, imported or migrated.
- If the browser blocks storage, the app warns and keeps data in memory for the
  tab; export a backup.
- If saved data is corrupt, the app starts empty, saves a raw recovery copy and
  offers a download.

There is no multi-device sync in this version. Use export/import to move data
between devices.

## Development

```bash
npm install          # dev dependency: Playwright (browser tests)
npm test             # core logic tests (node:test)
npm run check        # syntax checks for all scripts
npm run test:browser # Playwright E2E (requires Chromium)
npm run icons        # regenerate PNG icons from scripts/generate-icons.js
```

For the browser test, install the browser once:

```bash
npx playwright install chromium
npm run test:browser
```

The E2E suite starts its own server on port 8123 (override with `E2E_PORT`),
tests the full UI flow, backup/restore/undo, legacy migration, corrupt-data
recovery, print CSS, and offline reload via the service worker.

### Project structure

```
index.html              App shell, forms, accessible modals
style.css               Responsive styles, print styles, a11y
core.js                 Pure, DOM-free business rules and backup/validation logic
app.js                  State, rendering, storage, UI actions
manifest.webmanifest    PWA manifest
sw.js                   App-shell cache and offline handling
server.js               Zero-dependency static server for local use
icons/                  Generated PNG/SVG icons
scripts/generate-icons.js
tests/core.test.js      Node core-logic tests
e2e/smoke.js            Playwright end-to-end test
```

### Backup format

```json
{
  "app": "CridoSales",
  "schemaVersion": 2,
  "version": 2,
  "exportedAt": "2026-12-18T00:00:00.000Z",
  "business": { "name": "...", "phone": "...", "address": "..." },
  "sales": [
    { "id": "uuid", "name": "Rice", "price": 1000, "cust": "Cash", "debt": false, "date": "2026-12-18", "time": "09:05" }
  ],
  "payments": [
    { "id": "uuid", "customer": "Amina", "amount": 300, "date": "2026-12-18", "time": "10:00" }
  ]
}
```

Imports accept this version, the original v1 backup shape, and a bare legacy
array of sales (with no payments). Invalid files are rejected with a specific
message rather than partially imported.

### Core rules

- A payment cannot exceed the customer's outstanding balance.
- Editing a credit sale downward is blocked when the customer's payments would
  exceed the remaining credit.
- Deleting a credit sale is blocked when its customer's payments would exceed
  the remaining credit after deletion.
- Moving/renaming a credit sale to/from a customer with payments is blocked
  unless the ledger stays balanced.
- Sales and payments are assigned unique IDs (UUID, with a fallback), validated
  dates and `HH:MM` times.

### Browser support

Modern evergreen browsers (Chrome, Edge, Firefox, Safari). Service workers and
installability require HTTPS or localhost. iOS Safari supports adding the web
app to the home screen; an apple-touch-icon is included.

## Troubleshooting

- **Offline does not work**: make sure the site is served over HTTPS/localhost,
  loaded once, and that the service worker is active. Check DevTools > Application
  > Service Workers.
- **A new version still appears**: reload when prompted, or bump
  `CACHE_VERSION` in `sw.js` and redeploy.
- **Storage full / data not saved**: export a backup immediately, clear space,
  and re-open the app. The app keeps the latest in-memory state but cannot write
  to a full storage.
- **Old data looks wrong**: legacy data is migrated once; invalid records are
  skipped with a warning. Use a backup from before the upgrade if you need the
  original records.
- **File opened directly and PWA features are missing**: that is expected; use a
  local server or HTTPS hosting for install/offline.

## Notes

CridoSales is provided as-is. It is intended as a local business record, not an
accounting or tax filing system. Keep backups and verify financial records
against your own processes. Built by Cridonix Technologies.