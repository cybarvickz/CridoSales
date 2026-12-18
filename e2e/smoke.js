#!/usr/bin/env node
/*
 * End-to-end smoke test for CridoSales.
 *
 * Requires Playwright and a Chromium browser:
 *   npm install
 *   npx playwright install chromium
 *   npm run test:browser
 *
 * The test starts the built-in static server, exercises the UI, backup and
 * restore flows, legacy migration, corrupt-data recovery, print CSS, and
 * offline loading through the service worker.
 */
"use strict";

const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const PORT = Number(process.env.E2E_PORT) || 8123;
const BASE = "http://127.0.0.1:" + PORT + "/";
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "cridosales-e2e-"));

let chromium;
try {
  ({ chromium } = require("playwright"));
} catch (error) {
  console.error("Playwright is not installed. Run: npm install && npx playwright install chromium");
  process.exit(1);
}

const server = spawn(process.execPath, ["server.js"], {
  cwd: ROOT,
  env: Object.assign({}, process.env, { HOST: "127.0.0.1", PORT: String(PORT) }),
  stdio: ["ignore", "pipe", "pipe"]
});

let serverOutput = "";
server.stdout.on("data", (chunk) => { serverOutput += chunk; });
server.stderr.on("data", (chunk) => { serverOutput += chunk; });

function waitForServer() {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const attempt = () => {
      fetch(BASE)
        .then((response) => {
          if (response.ok) resolve();
          else if (Date.now() - started > 5000) reject(new Error("Server returned " + response.status()));
          else setTimeout(attempt, 100);
        })
        .catch(() => {
          if (Date.now() - started > 5000) reject(new Error("Server did not start:\n" + serverOutput));
          else setTimeout(attempt, 100);
        });
    };
    attempt();
  });
}

function localDateKey(date = new Date()) {
  return date.getFullYear() + "-" +
    String(date.getMonth() + 1).padStart(2, "0") + "-" +
    String(date.getDate()).padStart(2, "0");
}

async function main() {
  await waitForServer();

  const browser = await chromium.launch();
  const errors = [];

  /* ---------------- Flow 1: sales, payments, integrity, backup/restore ---------------- */
  const context = await browser.newContext({
    acceptDownloads: true,
    viewport: { width: 390, height: 844 }
  });
  const page = await context.newPage();

  page.on("pageerror", (error) => errors.push("pageerror: " + error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push("console: " + message.text());
  });

  const text = async (selector) => (await page.textContent(selector)).trim();
  const toastError = (pattern) => page.waitForFunction(
    (value) => Array.from(document.querySelectorAll(".toast.error")).some((node) =>
      node.textContent.indexOf(value) !== -1
    ),
    pattern,
    { timeout: 3000 }
  );

  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.waitForSelector("#todayTotal");
  assert.equal(await page.title(), "CridoSales — Sales & Debt Tracker");

  for (const asset of [
    "manifest.webmanifest",
    "icons/icon-192.png",
    "icons/icon-512.png",
    "icons/icon-maskable-512.png",
    "icons/apple-touch-icon.png",
    "icons/icon.svg"
  ]) {
    assert.equal((await page.request.get(BASE + asset)).status(), 200, asset);
  }

  // Cash sale
  await page.check('input[name="saleType"][value="cash"]');
  await page.fill("#itemName", "Rice");
  await page.fill("#itemPrice", "1000");
  await page.click("button.record");
  await page.waitForFunction(() => document.querySelector("#todayTotal").textContent.includes("1,000"));
  assert.equal((await text("#salesCount")).trim(), "1");

  // Credit sale
  await page.check('input[name="saleType"][value="credit"]');
  assert.equal(await page.isVisible("#creditFields"), true);
  await page.fill("#itemName", "Groundnut oil");
  await page.fill("#itemPrice", "2500");
  await page.fill("#custName", "Amina");
  await page.click("button.record");
  await page.waitForFunction(() => document.querySelector("#totalOwed").textContent.includes("2,500"));
  assert.equal((await text("#debtorCount")).trim(), "1");

  // Payment within balance
  await page.fill("#paymentCustomer", "Amina");
  await page.fill("#paymentAmount", "300");
  await page.click("#paymentForm button[type=submit]");
  await page.waitForFunction(() => document.querySelector("#debtList").textContent.includes("2,200"));

  // Overpayment is rejected
  await page.fill("#paymentCustomer", "Amina");
  await page.fill("#paymentAmount", "3000");
  await page.click("#paymentForm button[type=submit]");
  await toastError("currently owes");
  assert.equal((await page.textContent("#debtList")).includes("2,200"), true);

  // Customer statement tabs
  await page.locator("#debtList [data-action='view-customer']").click();
  await page.waitForSelector("#customerModal.open");
  assert.equal((await text("#customerModalName")).trim(), "Amina");
  assert.equal((await text("#customerModalBalance")).includes("2,200"), true);
  await page.click("#tabPayments");
  await page.waitForFunction(() => document.querySelector("#customerModalBody").textContent.includes("₦300"));
  await page.click("#tabCredit");
  await page.waitForFunction(() => document.querySelector("#customerModalBody").textContent.includes("Groundnut oil"));
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector("#customerModal").classList.contains("open"));
  assert.equal((await page.evaluate(() => document.activeElement && document.activeElement.textContent.trim())).trim(), "View");

  // Edit credit sale: reduction allowed while covered by other credit
  await page.locator("#salesList [aria-label='Edit sale for Groundnut oil']").click();
  await page.waitForSelector("#editModal.open");
  assert.equal((await text("#editTypeHint")).includes("Credit"), true);
  await page.fill("#editItemPrice", "2000");
  await page.click("#editForm button[type=submit]");
  await page.waitForFunction(() => document.querySelector("#totalOwed").textContent.includes("1,700"));

  // Reduction below payments is blocked
  await page.locator("#salesList [aria-label='Edit sale for Groundnut oil']").click();
  await page.waitForSelector("#editModal.open");
  await page.fill("#editItemPrice", "200");
  await page.click("#editForm button[type=submit]");
  await toastError("payments larger than their credit balance");
  assert.equal((await page.textContent("#totalOwed")).includes("1,700"), true);
  await page.click("#editModal [data-action='close-modal']");

  // Deleting a paid credit sale is blocked
  await page.locator("#salesList [aria-label='Delete sale for Groundnut oil']").click();
  await toastError("payments attached");
  assert.equal((await page.textContent("#totalOwed")).includes("1,700"), true);
  assert.equal(await page.locator("#confirmModal.open").count(), 0);

  // Deleting a cash sale uses the confirmation dialog
  await page.locator("#salesList [aria-label='Delete sale for Rice']").click();
  await page.waitForSelector("#confirmModal.open");
  await page.click("#confirmOkButton");
  await page.waitForFunction(() => document.querySelector("#salesCount").textContent.trim() === "1");

  // Backup export, wipe, restore
  const downloadPromise = page.waitForEvent("download");
  await page.click('[data-action="export-backup"]');
  const download = await downloadPromise;
  assert.match(download.suggestedFilename(), /cridosales-backup-.*\.json$/);
  await download.saveAs(path.join(TMP, "backup.json"));

  const backup = JSON.parse(fs.readFileSync(path.join(TMP, "backup.json"), "utf8"));
  assert.equal(backup.schemaVersion, 2);
  assert.equal(backup.sales.length, 1);
  assert.equal(backup.payments.length, 1);
  assert.equal(backup.business.name, "CridoSales");

  await page.click('[data-action="clear-all"]');
  await page.waitForSelector("#confirmModal.open");
  await page.click("#confirmOkButton");
  await page.waitForFunction(() => document.querySelector("#totalOwed").textContent.includes("₦0"));
  assert.equal((await text("#salesCount")).trim(), "0");
  assert.equal((await text("#paymentCount")).trim(), "0");

  await page.setInputFiles("#importFile", path.join(TMP, "backup.json"));
  await page.waitForSelector("#confirmModal.open");
  await page.click("#confirmOkButton");
  await page.waitForFunction(() => document.querySelector("#totalOwed").textContent.includes("1,700"));
  assert.equal((await text("#debtorCount")).trim(), "1");
  assert.equal(await page.isVisible("#undoRestoreButton"), true);

  // CSV export after restore
  const csvDownloadPromise = page.waitForEvent("download");
  await page.click('[data-action="export-csv"]');
  const csvDownload = await csvDownloadPromise;
  await csvDownload.saveAs(path.join(TMP, "export.csv"));
  const csv = fs.readFileSync(path.join(TMP, "export.csv"), "utf8");
  assert.ok(csv.startsWith("\ufeffType,Date,Time,Item,Customer,Amount,Status"));
  assert.ok(csv.includes("Groundnut"));
  assert.ok(csv.includes("Amina"));

  // Undo snapshot persists across reload
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForFunction(() => document.querySelector("#totalOwed").textContent.includes("1,700"));
  assert.equal(await page.isVisible("#undoRestoreButton"), true);
  await page.click('#undoRestoreButton[data-action="undo-restore"]');
  await page.waitForSelector("#confirmModal.open");
  await page.click("#confirmOkButton");
  await page.waitForFunction(() => document.querySelector("#totalOwed").textContent.includes("₦0"));
  assert.equal(await page.isVisible("#undoRestoreButton"), false);

  // Persistence across reload
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForFunction(() => document.querySelector("#totalOwed").textContent.includes("₦0"));

  // Restore again for the offline test
  await page.setInputFiles("#importFile", path.join(TMP, "backup.json"));
  await page.waitForSelector("#confirmModal.open");
  await page.click("#confirmOkButton");
  await page.waitForFunction(() => document.querySelector("#totalOwed").textContent.includes("1,700"));

  const controller = await page.evaluate(async () => {
    if (!("serviceWorker" in navigator)) return false;
    const registration = await navigator.serviceWorker.ready;
    return Boolean(registration.active && navigator.serviceWorker.controller);
  });
  assert.equal(controller, true, "service worker should control the page");

  // Offline reload must use the cached shell
  await context.setOffline(true);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.querySelector("#totalOwed").textContent.includes("1,700"));
  await context.setOffline(false);

  assert.equal(errors.length, 0, "unexpected console/page errors:\n" + errors.join("\n"));
  await context.close();

  /* ---------------- Flow 2: business details, print, migration, recovery ---------------- */
  const context2 = await browser.newContext({ acceptDownloads: true, viewport: { width: 390, height: 844 } });
  const page2 = await context2.newPage();
  const page2Errors = [];
  page2.on("pageerror", (error) => page2Errors.push(error.message));
  page2.on("console", (message) => {
    if (message.type() === "error") page2Errors.push("console: " + message.text());
  });

  await page2.goto(BASE, { waitUntil: "networkidle" });

  await page2.fill("#businessName", "Ada's Kitchen");
  await page2.fill("#businessPhone", "0803 000 0000");
  await page2.fill("#businessAddress", "Lagos");
  await page2.click("#businessForm button[type=submit]");
  await page2.waitForFunction(() => Array.from(document.querySelectorAll(".toast.success")).some((node) =>
    node.textContent.includes("Business details saved")
  ));

  await page2.fill("#itemName", "Salt");
  await page2.fill("#itemPrice", "200");
  await page2.click("button.record");
  await page2.waitForFunction(() => document.querySelector("#todayTotal").textContent.includes("200"));

  await page2.check('input[name="saleType"][value="credit"]');
  await page2.fill("#itemName", "Fish");
  await page2.fill("#itemPrice", "5000");
  await page2.fill("#custName", "Baba");
  await page2.click("button.record");
  await page2.waitForFunction(() => document.querySelector("#totalOwed").textContent.includes("5,000"));

  // Cash edit keeps the customer field disabled and ignores it.
  await page2.locator("#salesList [aria-label='Edit sale for Salt']").click();
  await page2.waitForSelector("#editModal.open");
  assert.equal(await page2.isDisabled("#editCustName"), true);
  assert.equal((await page2.textContent("#editTypeHint")).includes("Cash sale"), true);
  await page2.fill("#editItemName", "Salt bulk");
  await page2.click("#editForm button[type=submit]");
  await page2.waitForFunction(() => document.querySelector("#salesList").textContent.includes("Salt bulk"));

  // Receipt includes business details and credit status
  await page2.locator("#salesList [aria-label='View receipt for Fish']").click();
  await page2.waitForSelector("#receiptModal.open");
  const receiptText = await page2.textContent("#receiptBody");
  assert.match(receiptText, /Ada's Kitchen/);
  assert.match(receiptText, /0803 000 0000/);
  assert.match(receiptText, /Lagos/);
  assert.match(receiptText, /Baba/);
  assert.match(receiptText, /Recorded on credit/);
  assert.match(receiptText, /₦5,000/);

  // Print media shows only the receipt
  await page2.emulateMedia({ media: "print" });
  const printState = await page2.evaluate(() => ({
    app: getComputedStyle(document.querySelector(".app")).display,
    modal: getComputedStyle(document.querySelector("#receiptModal")).display
  }));
  assert.equal(printState.app, "none");
  assert.equal(printState.modal, "flex");
  await page2.emulateMedia({ media: "screen" });
  await page2.click("#receiptModal [data-action='close-modal']");

  assert.equal(page2Errors.length, 0, "errors:\n" + page2Errors.join("\n"));
  await context2.close();

  // Legacy local-data migration
  const context3 = await browser.newContext();
  const page3 = await context3.newPage();
  const page3Errors = [];
  page3.on("pageerror", (error) => page3Errors.push(error.message));

  await page3.addInitScript((dateKey) => {
    localStorage.setItem("crido_sales", JSON.stringify([
      { id: 1, name: "Old rice", price: 500, cust: "Cash", debt: false, date: dateKey, time: "08:00" },
      { id: 2, name: "Old oil", price: 800, cust: "Baba", debt: true, date: dateKey, time: "09:30" }
    ]));
    localStorage.setItem("crido_payments", JSON.stringify([
      { id: 3, customer: "Baba", amount: 300, date: dateKey, time: "10:00" }
    ]));
  }, localDateKey());

  await page3.goto(BASE, { waitUntil: "networkidle" });
  await page3.waitForFunction(() => document.querySelector("#todayTotal").textContent.includes("1,300"));
  assert.equal((await page3.textContent("#totalOwed")).includes("500"), true);
  assert.equal((await page3.textContent("#debtorCount")).trim(), "1");
  assert.equal(await page3.evaluate(() => localStorage.getItem("crido_sales")), null);
  assert.equal(await page3.evaluate(() => localStorage.getItem("crido_payments")), null);

  const migrated = await page3.evaluate(() => JSON.parse(localStorage.getItem("crido.v2.data")));
  assert.equal(typeof migrated.sales[0].id, "string");
  assert.equal(migrated.sales.find((sale) => sale.name === "Old oil").cust, "Baba");
  assert.equal(page3Errors.length, 0);
  await context3.close();

  // Corrupt data recovery
  const context4 = await browser.newContext({ acceptDownloads: true });
  const page4 = await context4.newPage();
  await page4.addInitScript(() => localStorage.setItem("crido.v2.data", "{corrupt json"));
  await page4.goto(BASE, { waitUntil: "networkidle" });
  await page4.waitForFunction(() => {
    const banner = document.querySelector(".banner.error");
    return banner && banner.textContent.includes("could not be read");
  });

  const recoveryDownload = page4.waitForEvent("download");
  await page4.click(".banner.error .banner-action");
  const recovery = await recoveryDownload;
  assert.match(recovery.suggestedFilename(), /recovery.*\.txt$/);
  await recovery.saveAs(path.join(TMP, "recovery.txt"));
  assert.equal(fs.readFileSync(path.join(TMP, "recovery.txt"), "utf8"), "{corrupt json");
  await context4.close();

  // Invalid backup is rejected
  const context5 = await browser.newContext();
  const page5 = await context5.newPage();
  const invalidPath = path.join(TMP, "invalid-backup.json");
  fs.writeFileSync(invalidPath, JSON.stringify({
    schemaVersion: 2,
    sales: [{ name: "Bad", price: -1, cust: "Cash", debt: false, date: localDateKey(), time: "09:00" }],
    payments: []
  }));
  await page5.goto(BASE, { waitUntil: "networkidle" });
  await page5.setInputFiles("#importFile", invalidPath);
  await page5.waitForFunction(() => Array.from(document.querySelectorAll(".toast.error")).some((node) =>
    node.textContent.includes("invalid record")
  ));
  assert.equal(await page5.locator("#confirmModal.open").count(), 0);
  assert.equal(await page5.textContent("#salesCount"), "0");
  await context5.close();

  await browser.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log("E2E PASSED");
}

main()
  .catch((error) => {
    console.error("E2E FAILED");
    console.error(error);
    if (serverOutput) console.error("Server output:\n" + serverOutput);
    process.exitCode = 1;
  })
  .finally(() => {
    server.kill();
  });