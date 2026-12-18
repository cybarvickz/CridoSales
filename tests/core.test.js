"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const Core = require("../core.js");

function sale(overrides) {
  return Object.assign({
    id: "sale-1",
    name: "Rice",
    price: 1000,
    cust: "Cash",
    debt: false,
    date: "2026-12-18",
    time: "09:00"
  }, overrides);
}

function payment(overrides) {
  return Object.assign({
    id: "payment-1",
    customer: "Amina",
    amount: 300,
    date: "2026-12-18",
    time: "10:00"
  }, overrides);
}

test("money formats naira with grouping and optional cents", () => {
  assert.equal(Core.money(0), "₦0");
  assert.equal(Core.money(1000), "₦1,000");
  assert.equal(Core.money(1234.5), "₦1,234.50");
  assert.equal(Core.money("2,500.25"), "₦2,500.25");
  assert.equal(Core.money(NaN), "₦0");
  assert.equal(Core.money(-5), "₦-5");
});

test("number parsing accepts grouped input and rejects junk", () => {
  assert.equal(Core.toFiniteNumber("1,200.50"), 1200.5);
  assert.equal(Core.toFiniteNumber(12), 12);
  assert.ok(Number.isNaN(Core.toFiniteNumber("")));
  assert.ok(Number.isNaN(Core.toFiniteNumber("abc")));
});

test("date and time helpers validate and normalise", () => {
  assert.equal(Core.isValidDateKey("2026-12-18"), true);
  assert.equal(Core.isValidDateKey("2024-02-29"), true);
  assert.equal(Core.isValidDateKey("2026-02-29"), false);
  assert.equal(Core.isValidDateKey("2026-13-01"), false);
  assert.equal(Core.isValidDateKey("18/12/2026"), false);
  assert.equal(Core.isValidMonthKey("2026-12"), true);
  assert.equal(Core.isValidMonthKey("2026-13"), false);

  assert.equal(Core.normalizeTime("9:05"), "09:05");
  assert.equal(Core.normalizeTime("09:05:00"), "09:05");
  assert.equal(Core.normalizeTime("12:30 PM"), "12:30");
  assert.equal(Core.normalizeTime("12:30 AM"), "00:30");
  assert.equal(Core.normalizeTime("25:00"), "");
  assert.equal(Core.normalizeTime("09:60"), "");
});

test("normalizeSale creates valid records and rejects invalid input", () => {
  const cash = Core.normalizeSale({ name: "  Rice  ", price: "1,000.50", debt: false, date: "2026-12-18", time: "9:05" });
  assert.equal(cash.name, "Rice");
  assert.equal(cash.price, 1000.5);
  assert.equal(cash.cust, "Cash");
  assert.equal(cash.time, "09:05");

  const credit = Core.normalizeSale({ name: "Groundnut oil", price: 2500, cust: "  Amina ", debt: true, date: "2026-12-18", time: "10:00", id: 42 });
  assert.equal(credit.cust, "Amina");
  assert.equal(credit.id, "42");

  assert.throws(() => Core.normalizeSale({ name: "", price: 100, debt: false, date: "2026-12-18", time: "09:00" }), /Item name is required/);
  assert.throws(() => Core.normalizeSale({ name: "Rice", price: 0, debt: false, date: "2026-12-18", time: "09:00" }), /greater than zero/);
  assert.throws(() => Core.normalizeSale({ name: "Rice", price: -1, debt: false, date: "2026-12-18", time: "09:00" }), /greater than zero/);
  assert.throws(() => Core.normalizeSale({ name: "Rice", price: 100, debt: true, date: "2026-12-18", time: "09:00" }), /Customer name is required/);
  assert.throws(() => Core.normalizeSale({ name: "Rice", price: 100, debt: false, date: "2026-02-30", time: "09:00" }), /Valid sale date/);
  assert.throws(() => Core.normalizeSale({ name: "Rice", price: 100, debt: false, date: "2026-12-18", time: "25:00" }), /Valid sale time/);
});

test("normalizePayment creates valid records and rejects invalid input", () => {
  const record = Core.normalizePayment({ customer: " Amina ", amount: "250.5", date: "2026-12-18", time: "11:30", id: 7 });
  assert.equal(record.customer, "Amina");
  assert.equal(record.amount, 250.5);
  assert.equal(record.id, "7");

  assert.throws(() => Core.normalizePayment({ customer: "", amount: 100, date: "2026-12-18", time: "09:00" }), /Customer name is required/);
  assert.throws(() => Core.normalizePayment({ customer: "Amina", amount: 0, date: "2026-12-18", time: "09:00" }), /must be greater than zero/);
  assert.throws(() => Core.normalizePayment({ customer: "Amina", amount: 100, date: "2026-02-30", time: "09:00" }), /Valid payment date/);
});

test("customer balances aggregate credit and payments case-insensitively", () => {
  const sales = [
    sale({ id: "s1", name: "Rice", price: 1000, cust: "Amina", debt: true }),
    sale({ id: "s2", name: "Oil", price: 500, cust: "amina", debt: true }),
    sale({ id: "s3", name: "Cash item", price: 999, cust: "Cash", debt: false })
  ];
  const payments = [
    payment({ id: "p1", customer: " AMINA ", amount: 300 }),
    payment({ id: "p2", customer: "Amina", amount: 100.25 })
  ];

  assert.equal(Core.getCustomerCredit(sales, "Amina"), 1500);
  assert.equal(Core.getCustomerPaid(payments, "amina"), 400.25);
  assert.equal(Core.getCustomerBalance(sales, payments, "Amina"), 1099.75);
  assert.equal(Core.getCustomerBalance(sales, payments, "Baba"), 0);
});

test("customer balance can be negative when legacy data overpaid", () => {
  const sales = [sale({ cust: "Amina", debt: true, price: 100 })];
  const payments = [payment({ customer: "Amina", amount: 250 })];
  assert.equal(Core.getCustomerBalance(sales, payments, "Amina"), -150);
});

test("canRecordPayment enforces the outstanding balance", () => {
  const sales = [sale({ cust: "Amina", debt: true, price: 1000 })];
  const payments = [payment({ customer: "Amina", amount: 300 })];

  assert.deepEqual(Core.canRecordPayment(sales, payments, "Amina", 700), { ok: true, balance: 700 });
  assert.equal(Core.canRecordPayment(sales, payments, "Amina", 700.01).ok, false);
  assert.equal(Core.canRecordPayment(sales, payments, "Amina", 700.01).code, "OVERPAYMENT");
  assert.equal(Core.canRecordPayment(sales, payments, "Baba", 100).code, "NO_DEBT");
  assert.equal(Core.canRecordPayment(sales, payments, "", 100).code, "CUSTOMER_REQUIRED");
  assert.equal(Core.canRecordPayment(sales, payments, "Amina", 0).code, "INVALID_AMOUNT");
});

test("canDeleteSale blocks deleting a credit sale that is already paid down", () => {
  const sales = [
    sale({ id: "s1", cust: "Amina", debt: true, price: 1000 }),
    sale({ id: "s2", cust: "Amina", debt: true, price: 500 })
  ];
  const payments = [payment({ customer: "Amina", amount: 300 })];

  // Another ₦500 sale remains, so the ₦300 payment is covered after deletion.
  assert.equal(Core.canDeleteSale(sales, payments, sales[0]).ok, true);

  payments.push(payment({ id: "p2", customer: "Amina", amount: 800, date: "2026-12-19", time: "11:00" }));
  assert.equal(Core.canDeleteSale(sales, payments, sales[0]).ok, false);
  assert.equal(Core.canDeleteSale(sales, payments, sales[0]).code, "PAID_OVER_CREDIT");

  assert.equal(Core.canDeleteSale(sales, payments, sale({ id: "s3", debt: false })).ok, true);
});

test("canEditCreditSale prevents reductions that create overpayment", () => {
  const sales = [sale({ id: "s1", cust: "Amina", debt: true, price: 1000 })];
  const payments = [payment({ customer: "Amina", amount: 300 })];

  assert.equal(Core.canEditCreditSale(sales, payments, sales[0], { price: 1200, customer: "Amina" }).ok, true);
  assert.equal(Core.canEditCreditSale(sales, payments, sales[0], { price: 700, customer: "Amina" }).ok, true);
  assert.equal(Core.canEditCreditSale(sales, payments, sales[0], { price: 250, customer: "Amina" }).ok, false);
  assert.equal(Core.canEditCreditSale(sales, payments, sales[0], { price: 250, customer: "Amina" }).code, "OVERPAYMENT");
  assert.equal(Core.canEditCreditSale(sales, payments, sale({ id: "s2", debt: false }), { price: 1, customer: "Amina" }).ok, true);
});

test("canEditCreditSale blocks renaming a customer with payments and checks both sides of a move", () => {
  const sales = [
    sale({ id: "s1", cust: "Amina", debt: true, price: 1000 }),
    sale({ id: "s2", cust: "Baba", debt: true, price: 200 })
  ];
  const payments = [payment({ customer: "Amina", amount: 300 })];

  assert.equal(Core.canEditCreditSale(sales, payments, sales[0], { price: 1000, customer: "Baba" }).ok, false);
  assert.equal(Core.canEditCreditSale(sales, payments, sales[0], { price: 1000, customer: "Baba" }).code, "CUSTOMER_HAS_PAYMENTS");

  const cleanSales = [sale({ id: "s1", cust: "Amina", debt: true, price: 1000 })];
  assert.equal(Core.canEditCreditSale(cleanSales, [], cleanSales[0], { price: 1000, customer: "Baba" }).ok, true);

  const overpaidSales = [
    sale({ id: "s1", cust: "Amina", debt: true, price: 1000 }),
    sale({ id: "s2", cust: "Baba", debt: true, price: 200 })
  ];
  const overpaidPayments = [
    payment({ customer: "Amina", amount: 300 }),
    payment({ customer: "Baba", amount: 2000 })
  ];
  assert.equal(Core.canEditCreditSale(overpaidSales, overpaidPayments, overpaidSales[0], { price: 1000, customer: "Baba" }).ok, false);
});

test("validateBackup accepts current, v1 and legacy formats and rejects corrupt data", () => {
  const current = {
    app: "CridoSales",
    schemaVersion: 2,
    sales: [sale({ id: "s1" })],
    payments: [payment({ id: "p1" })],
    business: { name: "My Shop", phone: "0800", address: "Lagos" }
  };

  const valid = Core.validateBackup(current);
  assert.equal(valid.ok, true);
  assert.equal(valid.sales.length, 1);
  assert.equal(valid.payments.length, 1);
  assert.equal(valid.business.name, "My Shop");
  assert.equal(valid.schemaVersion, 2);

  const v1 = Core.validateBackup({
    app: "CridoSales",
    version: 1,
    sales: [sale({ id: "s1" })],
    payments: [payment({ id: "p1" })]
  });
  assert.equal(v1.ok, true);
  assert.equal(v1.version, 1);

  const legacy = Core.validateBackup([sale({ id: "s1" })]);
  assert.equal(legacy.ok, true);
  assert.equal(legacy.payments.length, 0);

  assert.equal(Core.validateBackup({ sales: "nope" }).ok, false);
  assert.equal(Core.validateBackup({ sales: [sale({ price: -5 })], payments: [] }).ok, false);
  assert.match(Core.validateBackup({ sales: [sale({ price: -5 })], payments: [] }).error, /Sale 1/);
  assert.equal(Core.validateBackup({ sales: [], payments: {} }).ok, false);
  assert.equal(Core.validateBackup(null).ok, false);
});

test("validateBackup regenerates duplicate ids but keeps unique records", () => {
  const result = Core.validateBackup({
    sales: [sale({ id: "same" }), sale({ id: "same", name: "Oil" })],
    payments: []
  });
  assert.equal(result.ok, true);
  assert.equal(result.sales.length, 2);
  assert.notEqual(result.sales[0].id, result.sales[1].id);
});

test("buildBackup and parseStoredState round-trip", () => {
  const data = {
    business: { name: "My Shop", phone: "0800", address: "Lagos" },
    sales: [sale({ id: "s1" })],
    payments: [payment({ id: "p1" })]
  };

  const backup = Core.buildBackup(data, "2026-12-18T12:00:00.000Z");
  assert.equal(backup.schemaVersion, 2);
  assert.equal(backup.business.name, "My Shop");

  const parsed = Core.parseStoredState(JSON.stringify(backup));
  assert.ok(parsed);
  assert.deepEqual(parsed.sales, backup.sales);
  assert.deepEqual(parsed.payments, backup.payments);
  assert.deepEqual(parsed.business, backup.business);

  assert.equal(Core.parseStoredState("{not json"), null);
  assert.equal(Core.parseStoredState(JSON.stringify({ sales: [sale({ price: -1 })] })), null);
});

test("migrateLegacyState stringifies ids and reports invalid records", () => {
  const migrated = Core.migrateLegacyState(
    [sale({ id: 123, cust: "Cash", debt: false }), sale({ id: "bad", price: -1 })],
    [payment({ id: 9, customer: "Amina", amount: 100 })]
  );

  assert.equal(migrated.sales.length, 1);
  assert.equal(migrated.sales[0].id, "123");
  assert.equal(migrated.payments.length, 1);
  assert.equal(migrated.payments[0].id, "9");
  assert.equal(migrated.issues.length, 1);
  assert.match(migrated.issues[0], /Sale 2/);
});

test("monthly summary aggregates the selected month and ranks items/debtors", () => {
  const sales = [
    sale({ id: "s1", name: "Rice", price: 1000, cust: "Amina", debt: true, date: "2026-12-01", time: "09:00" }),
    sale({ id: "s2", name: "Oil", price: 500, cust: "Cash", debt: false, date: "2026-12-02", time: "10:00" }),
    sale({ id: "s3", name: "Rice", price: 250, cust: "Baba", debt: true, date: "2026-12-03", time: "11:00" }),
    sale({ id: "s4", name: "Sugar", price: 999, cust: "Cash", debt: false, date: "2027-01-01", time: "09:00" })
  ];
  const payments = [
    payment({ id: "p1", customer: "Amina", amount: 400, date: "2026-12-05", time: "12:00" }),
    payment({ id: "p2", customer: "Amina", amount: 999, date: "2027-01-02", time: "12:00" })
  ];

  const summary = Core.getMonthlySummary(sales, payments, "2026-12");

  assert.equal(summary.saleCount, 3);
  assert.equal(summary.paymentCount, 1);
  assert.equal(summary.totalSales, 1750);
  assert.equal(summary.creditSales, 1250);
  assert.equal(summary.cashSales, 500);
  assert.equal(summary.paymentsIn, 400);
  assert.equal(summary.topItems[0].name, "Rice");
  assert.equal(summary.topItems[0].amount, 1250);
  assert.equal(summary.topItems[0].count, 2);
  assert.equal(summary.topDebtors[0].name, "Amina");
  assert.equal(summary.topDebtors[0].amount, 1000);

  const empty = Core.getMonthlySummary(sales, payments, "2026-13");
  assert.equal(empty.totalSales, 0);
  assert.equal(empty.topItems.length, 0);
});

test("statement includes customer, activity and outstanding balance", () => {
  const sales = [sale({ id: "s1", cust: "Amina", debt: true, price: 1000 })];
  const payments = [payment({ id: "p1", customer: "Amina", amount: 300 })];
  const text = Core.buildStatement({
    business: { name: "My Shop", phone: "0800" },
    customer: "Amina",
    sales: sales,
    payments: payments,
    generatedAt: "2026-12-18T12:00:00.000Z"
  });

  assert.match(text, /My Shop/);
  assert.match(text, /Customer: Amina/);
  assert.match(text, /Rice - ₦1,000/);
  assert.match(text, /₦300/);
  assert.match(text, /TOTAL CREDIT: ₦1,000/);
  assert.match(text, /TOTAL PAID: ₦300/);
  assert.match(text, /OUTSTANDING BALANCE: ₦700/);
});

test("CSV export quotes and escapes fields safely", () => {
  const csv = Core.buildSalesCsv(
    [sale({ id: "s1", name: 'Rice, "premium"', price: 1000, cust: "Amina", debt: true })],
    [payment({ id: "p1", customer: "Baba\nTest", amount: 250 })]
  );

  assert.ok(csv.startsWith("Type,Date,Time,Item,Customer,Amount,Status"));
  assert.ok(csv.includes('"Rice, ""premium"""'));
  assert.ok(csv.includes('"Baba\nTest"'));
  assert.ok(csv.includes("1000"));
  assert.ok(csv.includes("250"));
});

test("createId produces unique ids", () => {
  const ids = new Set(Array.from({ length: 100 }, () => Core.createId()));
  assert.equal(ids.size, 100);
  assert.match(Core.createId(), /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
});