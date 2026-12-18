/*
 * CridoSales core logic
 * ---------------------
 * Framework-free, DOM-free and usable from both the browser and Node.
 * Keeping money, validation, balances, reports and backup parsing here makes
 * the rules testable and guarantees the UI and the tests agree.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.CridoCore = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const APP_NAME = "CridoSales";
  const SCHEMA_VERSION = 2;
  const MAX_AMOUNT = 1000000000; // Guard against absurd values and display overflow.
  const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
  const MONTH_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])$/;

  /* ---------- numbers & money ---------- */

  function toFiniteNumber(value) {
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed === "") return NaN;
      const normalized = trimmed.replace(/,/g, "");
      const number = Number(normalized);
      return Number.isFinite(number) ? number : NaN;
    }
    const number = Number(value);
    return Number.isFinite(number) ? number : NaN;
  }

  function round2(value) {
    return Math.round((value + Number.EPSILON) * 100) / 100;
  }

  function money(amount) {
    const number = toFiniteNumber(amount);
    if (!Number.isFinite(number)) return "₦0";

    const rounded = round2(number);
    const hasCents = Math.abs(rounded % 1) > 1e-9;

    return "₦" + rounded.toLocaleString("en-NG", {
      minimumFractionDigits: hasCents ? 2 : 0,
      maximumFractionDigits: 2
    });
  }

  /* ---------- dates & times (local, 24-hour storage) ---------- */

  function dateKeyFrom(date) {
    const source = date instanceof Date ? date : new Date();
    return source.getFullYear() + "-" +
      String(source.getMonth() + 1).padStart(2, "0") + "-" +
      String(source.getDate()).padStart(2, "0");
  }

  function todayKey(date) {
    return dateKeyFrom(date || new Date());
  }

  function isValidDateKey(value) {
    const match = DATE_PATTERN.exec(String(value || ""));
    if (!match) return false;

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const date = new Date(year, month - 1, day);

    return date.getFullYear() === year &&
      date.getMonth() === month - 1 &&
      date.getDate() === day;
  }

  function isValidMonthKey(value) {
    return MONTH_PATTERN.test(String(value || ""));
  }

  function formatDateKey(value, options) {
    if (!isValidDateKey(value)) return String(value || "");
    const parts = String(value).split("-");
    const date = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    return date.toLocaleDateString("en-NG", options || {
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric"
    });
  }

  function normalizeTime(value) {
    const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(String(value || "").trim());
    if (!match) return "";

    let hours = Number(match[1]);
    const minutes = Number(match[2]);
    const suffix = (match[4] || "").toLowerCase();

    if (suffix === "pm" && hours !== 12) hours += 12;
    if (suffix === "am" && hours === 12) hours = 0;

    if (hours > 23 || minutes > 59) return "";

    return String(hours).padStart(2, "0") + ":" + String(minutes).padStart(2, "0");
  }

  function currentTime() {
    const now = new Date();
    return String(now.getHours()).padStart(2, "0") + ":" +
      String(now.getMinutes()).padStart(2, "0");
  }

  function formatDateTime(dateKey, time) {
    return formatDateKey(dateKey) + (time ? " · " + normalizeTime(time) : "");
  }

  /* ---------- ids ---------- */

  function createId() {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      try {
        return crypto.randomUUID();
      } catch (error) {
        /* Fall through to the deterministic fallback. */
      }
    }

    const bytes = new Uint8Array(16);
    if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
      crypto.getRandomValues(bytes);
    } else {
      for (let index = 0; index < bytes.length; index += 1) {
        bytes[index] = Math.floor(Math.random() * 256);
      }
    }

    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;

    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    return hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-" + hex.slice(12, 16) +
      "-" + hex.slice(16, 20) + "-" + hex.slice(20);
  }

  function normalizeId(value, fallback) {
    if (typeof value === "string" && value.trim() !== "") return value.trim().slice(0, 200);
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
    return fallback || createId();
  }

  /* ---------- record validation ---------- */

  function normalizeSale(input, options) {
    const source = input && typeof input === "object" ? input : {};
    const errors = [];

    const name = String(source.name == null ? "" : source.name).trim().slice(0, 200);
    const price = round2(toFiniteNumber(source.price));
    const debt = Boolean(source.debt);
    const customer = String(source.cust == null ? "" : source.cust).trim().slice(0, 120);
    const date = isValidDateKey(source.date) ? source.date : "";
    const time = normalizeTime(source.time);

    if (!name) errors.push("Item name is required.");
    if (!Number.isFinite(price) || price <= 0) errors.push("Price must be greater than zero.");
    if (Number.isFinite(price) && price > MAX_AMOUNT) errors.push("Price is too large.");
    if (debt && !customer) errors.push("Customer name is required for credit sales.");
    if (!date) errors.push("Valid sale date is required.");
    if (!time) errors.push("Valid sale time is required.");

    if (errors.length > 0) {
      const error = new Error(errors.join(" "));
      error.code = "INVALID_SALE";
      error.fields = errors;
      throw error;
    }

    return {
      id: normalizeId(source.id, options && options.id),
      name: name,
      price: price,
      cust: debt ? customer : "Cash",
      debt: debt,
      date: date,
      time: time
    };
  }

  function normalizePayment(input, options) {
    const source = input && typeof input === "object" ? input : {};
    const errors = [];

    const customer = String(source.customer == null ? "" : source.customer).trim().slice(0, 120);
    const amount = round2(toFiniteNumber(source.amount));
    const date = isValidDateKey(source.date) ? source.date : "";
    const time = normalizeTime(source.time);

    if (!customer) errors.push("Customer name is required.");
    if (!Number.isFinite(amount) || amount <= 0) errors.push("Payment amount must be greater than zero.");
    if (Number.isFinite(amount) && amount > MAX_AMOUNT) errors.push("Payment amount is too large.");
    if (!date) errors.push("Valid payment date is required.");
    if (!time) errors.push("Valid payment time is required.");

    if (errors.length > 0) {
      const error = new Error(errors.join(" "));
      error.code = "INVALID_PAYMENT";
      error.fields = errors;
      throw error;
    }

    return {
      id: normalizeId(source.id, options && options.id),
      customer: customer,
      amount: amount,
      date: date,
      time: time
    };
  }

  function normalizeBusiness(input) {
    const source = input && typeof input === "object" ? input : {};
    return {
      name: String(source.name == null ? "" : source.name).trim().slice(0, 120) || APP_NAME,
      phone: String(source.phone == null ? "" : source.phone).trim().slice(0, 40),
      address: String(source.address == null ? "" : source.address).trim().slice(0, 240)
    };
  }

  /* ---------- customer ledger ---------- */

  function normalizeName(value) {
    return String(value == null ? "" : value).trim().toLowerCase();
  }

  function getCustomerCredit(sales, customer) {
    const key = normalizeName(customer);
    return round2((Array.isArray(sales) ? sales : [])
      .filter((sale) => sale && sale.debt && normalizeName(sale.cust) === key)
      .reduce((sum, sale) => sum + toFiniteNumber(sale.price), 0));
  }

  function getCustomerPaid(payments, customer) {
    const key = normalizeName(customer);
    return round2((Array.isArray(payments) ? payments : [])
      .filter((payment) => payment && normalizeName(payment.customer) === key)
      .reduce((sum, payment) => sum + toFiniteNumber(payment.amount), 0));
  }

  function getCustomerBalance(sales, payments, customer) {
    return round2(getCustomerCredit(sales, customer) - getCustomerPaid(payments, customer));
  }

  /* ---------- integrity rules ---------- */

  function canDeleteSale(sales, payments, sale) {
    if (!sale || !sale.debt) return { ok: true };

    const paid = getCustomerPaid(payments, sale.cust);
    const remainingCredit = round2(getCustomerCredit(sales, sale.cust) - Number(sale.price || 0));

    if (paid > remainingCredit) {
      return {
        ok: false,
        code: "PAID_OVER_CREDIT",
        message: "This credit sale has payments attached. Removing it would leave the customer's payments larger than their remaining credit."
      };
    }

    return { ok: true };
  }

  function canEditCreditSale(sales, payments, sale, changes) {
    if (!sale || !sale.debt) return { ok: true };

    const source = changes && typeof changes === "object" ? changes : {};
    const newPrice = round2(toFiniteNumber(source.price));
    const newCustomer = String(source.customer == null ? sale.cust : source.customer).trim().slice(0, 120);

    if (!Number.isFinite(newPrice) || newPrice <= 0) {
      return { ok: false, code: "INVALID_PRICE", message: "Enter a valid price." };
    }

    const oldCustomer = sale.cust;
    const sameCustomer = normalizeName(oldCustomer) === normalizeName(newCustomer);

    if (!sameCustomer && getCustomerPaid(payments, oldCustomer) > 0) {
      return {
        ok: false,
        code: "CUSTOMER_HAS_PAYMENTS",
        message: "This customer has payments recorded. Move the sale only after deleting those payments or re-entering the sale."
      };
    }

    const primaryCustomer = sameCustomer ? oldCustomer : newCustomer;
    const otherCustomer = sameCustomer ? null : oldCustomer;

    const primaryCreditAfter = round2(
      getCustomerCredit(sales, primaryCustomer) -
      (sameCustomer ? Number(sale.price || 0) : 0) +
      newPrice
    );
    const primaryPaid = getCustomerPaid(payments, primaryCustomer);

    if (primaryPaid > primaryCreditAfter) {
      return {
        ok: false,
        code: "OVERPAYMENT",
        message: "This change would leave the customer's payments larger than their credit balance."
      };
    }

    if (otherCustomer) {
      const otherCreditAfter = round2(
        getCustomerCredit(sales, otherCustomer) - Number(sale.price || 0)
      );
      const otherPaid = getCustomerPaid(payments, otherCustomer);

      if (otherPaid > otherCreditAfter) {
        return {
          ok: false,
          code: "OVERPAYMENT",
          message: "Removing this sale would leave the other customer's payments larger than their credit balance."
        };
      }
    }

    return { ok: true };
  }

  function canRecordPayment(sales, payments, customer, amount) {
    const cleanCustomer = String(customer == null ? "" : customer).trim();
    const value = round2(toFiniteNumber(amount));

    if (!cleanCustomer) {
      return { ok: false, code: "CUSTOMER_REQUIRED", message: "Enter the customer's name." };
    }

    if (!Number.isFinite(value) || value <= 0) {
      return { ok: false, code: "INVALID_AMOUNT", message: "Enter a valid payment amount." };
    }

    const balance = getCustomerBalance(sales, payments, cleanCustomer);

    if (balance <= 0) {
      return {
        ok: false,
        code: "NO_DEBT",
        message: cleanCustomer + " has no outstanding debt."
      };
    }

    if (value > balance) {
      return {
        ok: false,
        code: "OVERPAYMENT",
        message: cleanCustomer + " currently owes " + money(balance) + "."
      };
    }

    return { ok: true, balance: balance };
  }

  /* ---------- backups ---------- */

  function validateBackup(payload) {
    let salesSource;
    let paymentsSource;
    let businessSource;
    let version = 0;

    if (Array.isArray(payload)) {
      salesSource = payload;
      paymentsSource = [];
    } else if (payload && typeof payload === "object") {
      salesSource = payload.sales;
      paymentsSource = payload.payments;
      businessSource = payload.business;
      version = Number(payload.schemaVersion || payload.version || 0);
    } else {
      return { ok: false, error: "This file is not a valid CridoSales backup." };
    }

    if (!Array.isArray(salesSource)) {
      return { ok: false, error: "The backup is missing its sales list." };
    }

    if (!Array.isArray(paymentsSource)) {
      return { ok: false, error: "The backup is missing its payments list." };
    }

    const sales = [];
    const payments = [];
    const issues = [];
    const seenSaleIds = new Set();
    const seenPaymentIds = new Set();

    salesSource.forEach((raw, index) => {
      try {
        const sale = normalizeSale(raw, {
          id: raw && raw.id != null ? String(raw.id) : undefined
        });

        if (seenSaleIds.has(sale.id)) sale.id = createId();
        seenSaleIds.add(sale.id);
        sales.push(sale);
      } catch (error) {
        issues.push("Sale " + (index + 1) + ": " + error.message);
      }
    });

    paymentsSource.forEach((raw, index) => {
      try {
        const payment = normalizePayment(raw, {
          id: raw && raw.id != null ? String(raw.id) : undefined
        });

        if (seenPaymentIds.has(payment.id)) payment.id = createId();
        seenPaymentIds.add(payment.id);
        payments.push(payment);
      } catch (error) {
        issues.push("Payment " + (index + 1) + ": " + error.message);
      }
    });

    if (issues.length > 0) {
      return {
        ok: false,
        error: "The backup contains " + issues.length + " invalid record(s). " + issues[0]
      };
    }

    return {
      ok: true,
      sales: sales,
      payments: payments,
      business: normalizeBusiness(businessSource),
      schemaVersion: SCHEMA_VERSION,
      version: version
    };
  }

  function buildBackup(data, exportedAt) {
    const source = data && typeof data === "object" ? data : {};

    return {
      app: APP_NAME,
      schemaVersion: SCHEMA_VERSION,
      version: SCHEMA_VERSION,
      exportedAt: exportedAt || new Date().toISOString(),
      business: normalizeBusiness(source.business),
      sales: (Array.isArray(source.sales) ? source.sales : []).map((sale) => Object.assign({}, sale)),
      payments: (Array.isArray(source.payments) ? source.payments : []).map((payment) => Object.assign({}, payment))
    };
  }

  function parseStoredState(raw) {
    if (typeof raw !== "string" || raw.trim() === "") return null;

    let payload;
    try {
      payload = JSON.parse(raw);
    } catch (error) {
      return null;
    }

    const result = validateBackup(payload);
    if (!result.ok) return null;

    return {
      sales: result.sales,
      payments: result.payments,
      business: result.business
    };
  }

  function buildStatement(options) {
    const input = options || {};
    const sales = Array.isArray(input.sales) ? input.sales : [];
    const payments = Array.isArray(input.payments) ? input.payments : [];
    const customer = String(input.customer == null ? "" : input.customer).trim();
    const business = normalizeBusiness(input.business);
    const generatedAt = input.generatedAt || new Date().toISOString();

    const key = normalizeName(customer);
    const customerSales = sales
      .filter((sale) => sale && sale.debt && normalizeName(sale.cust) === key)
      .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
    const customerPayments = payments
      .filter((payment) => payment && normalizeName(payment.customer) === key)
      .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));

    const balance = getCustomerBalance(sales, payments, customer);
    const lines = [];

    lines.push(business.name || APP_NAME);
    if (business.phone) lines.push("Phone: " + business.phone);
    if (business.address) lines.push("Address: " + business.address);
    lines.push("CREDIT STATEMENT");
    lines.push("Customer: " + (customer || "(unknown)"));
    lines.push("Statement date: " + new Date(generatedAt).toLocaleDateString("en-NG", {
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric"
    }));
    lines.push("----------------------------");
    lines.push("");
    lines.push("CREDIT SALES:");
    if (customerSales.length === 0) {
      lines.push("  (none)");
    } else {
      customerSales.forEach((sale) => {
        lines.push("  " + formatDateKey(sale.date) + " - " + sale.name + " - " + money(sale.price));
      });
    }

    lines.push("");
    lines.push("PAYMENTS:");
    if (customerPayments.length === 0) {
      lines.push("  (none)");
    } else {
      customerPayments.forEach((payment) => {
        lines.push("  " + formatDateKey(payment.date) + " - " + money(payment.amount));
      });
    }

    lines.push("");
    lines.push("----------------------------");
    lines.push("TOTAL CREDIT: " + money(getCustomerCredit(sales, customer)));
    lines.push("TOTAL PAID: " + money(getCustomerPaid(payments, customer)));
    lines.push("OUTSTANDING BALANCE: " + money(balance));
    lines.push("");
    lines.push("Built @ Cridonix Technologies");

    return lines.join("\n");
  }

  /* ---------- reports ---------- */

  function getMonthlySummary(sales, payments, monthKey) {
    const empty = {
      monthKey: String(monthKey || ""),
      totalSales: 0,
      creditSales: 0,
      cashSales: 0,
      paymentsIn: 0,
      saleCount: 0,
      paymentCount: 0,
      topItems: [],
      topDebtors: []
    };

    if (!isValidMonthKey(monthKey)) return empty;

    const monthSales = (Array.isArray(sales) ? sales : []).filter((sale) =>
      sale && sale.date && String(sale.date).slice(0, 7) === monthKey
    );
    const monthPayments = (Array.isArray(payments) ? payments : []).filter((payment) =>
      payment && payment.date && String(payment.date).slice(0, 7) === monthKey
    );

    const totalSales = round2(monthSales.reduce((sum, sale) => sum + toFiniteNumber(sale.price), 0));
    const creditSales = round2(monthSales
      .filter((sale) => sale.debt)
      .reduce((sum, sale) => sum + toFiniteNumber(sale.price), 0));

    const itemTotals = new Map();
    monthSales.forEach((sale) => {
      const label = String(sale.name || "").trim();
      const key = normalizeName(label);
      if (!key) return;
      const existing = itemTotals.get(key);
      if (existing) {
        existing.amount = round2(existing.amount + toFiniteNumber(sale.price));
        existing.count += 1;
      } else {
        itemTotals.set(key, { name: label, amount: round2(toFiniteNumber(sale.price)), count: 1 });
      }
    });

    const debtorTotals = new Map();
    monthSales.filter((sale) => sale.debt).forEach((sale) => {
      const label = String(sale.cust || "").trim();
      const key = normalizeName(label);
      if (!key) return;
      const existing = debtorTotals.get(key);
      if (existing) {
        existing.amount = round2(existing.amount + toFiniteNumber(sale.price));
      } else {
        debtorTotals.set(key, { name: label, amount: round2(toFiniteNumber(sale.price)) });
      }
    });

    const topItems = Array.from(itemTotals.values())
      .sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name))
      .map((item) => ({ name: item.name, amount: item.amount, count: item.count }));

    const topDebtors = Array.from(debtorTotals.values())
      .sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name))
      .map((debtor) => ({ name: debtor.name, amount: debtor.amount }));

    return {
      monthKey: monthKey,
      totalSales: totalSales,
      creditSales: creditSales,
      cashSales: round2(totalSales - creditSales),
      paymentsIn: round2(monthPayments.reduce((sum, payment) => sum + toFiniteNumber(payment.amount), 0)),
      saleCount: monthSales.length,
      paymentCount: monthPayments.length,
      topItems: topItems,
      topDebtors: topDebtors
    };
  }

  /* ---------- CSV ---------- */

  function csvEscape(value) {
    const string = value == null ? "" : String(value);
    return /[",\r\n]/.test(string) ? '"' + string.replace(/"/g, '""') + '"' : string;
  }

  function buildSalesCsv(sales, payments) {
    const rows = [[
      "Type", "Date", "Time", "Item", "Customer", "Amount", "Status"
    ]];

    (Array.isArray(sales) ? sales : []).forEach((sale) => {
      rows.push([
        "Sale",
        sale.date,
        sale.time,
        sale.name,
        sale.cust,
        String(toFiniteNumber(sale.price)),
        sale.debt ? "Credit" : "Cash"
      ]);
    });

    (Array.isArray(payments) ? payments : []).forEach((payment) => {
      rows.push([
        "Payment",
        payment.date,
        payment.time,
        "",
        payment.customer,
        String(toFiniteNumber(payment.amount)),
        "Payment received"
      ]);
    });

    return rows
      .map((row) => row.map(csvEscape).join(","))
      .join("\r\n");
  }

  /* ---------- legacy migration ---------- */

  function migrateLegacyState(sales, payments) {
    const sourceSales = Array.isArray(sales) ? sales : [];
    const sourcePayments = Array.isArray(payments) ? payments : [];
    const nextSales = [];
    const nextPayments = [];
    const issues = [];

    sourceSales.forEach((raw, index) => {
      try {
        nextSales.push(normalizeSale(raw, {
          id: raw && raw.id != null ? String(raw.id) : undefined
        }));
      } catch (error) {
        issues.push("Sale " + (index + 1) + ": " + error.message);
      }
    });

    sourcePayments.forEach((raw, index) => {
      try {
        nextPayments.push(normalizePayment(raw, {
          id: raw && raw.id != null ? String(raw.id) : undefined
        }));
      } catch (error) {
        issues.push("Payment " + (index + 1) + ": " + error.message);
      }
    });

    return {
      sales: nextSales,
      payments: nextPayments,
      issues: issues
    };
  }

  return {
    APP_NAME: APP_NAME,
    SCHEMA_VERSION: SCHEMA_VERSION,
    MAX_AMOUNT: MAX_AMOUNT,
    createId: createId,
    normalizeId: normalizeId,
    toFiniteNumber: toFiniteNumber,
    round2: round2,
    money: money,
    dateKeyFrom: dateKeyFrom,
    todayKey: todayKey,
    isValidDateKey: isValidDateKey,
    isValidMonthKey: isValidMonthKey,
    formatDateKey: formatDateKey,
    normalizeTime: normalizeTime,
    currentTime: currentTime,
    formatDateTime: formatDateTime,
    normalizeSale: normalizeSale,
    normalizePayment: normalizePayment,
    normalizeBusiness: normalizeBusiness,
    normalizeName: normalizeName,
    getCustomerCredit: getCustomerCredit,
    getCustomerPaid: getCustomerPaid,
    getCustomerBalance: getCustomerBalance,
    canDeleteSale: canDeleteSale,
    canEditCreditSale: canEditCreditSale,
    canRecordPayment: canRecordPayment,
    validateBackup: validateBackup,
    buildBackup: buildBackup,
    parseStoredState: parseStoredState,
    buildStatement: buildStatement,
    getMonthlySummary: getMonthlySummary,
    buildSalesCsv: buildSalesCsv,
    migrateLegacyState: migrateLegacyState
  };
});