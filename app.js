/*
 * CridoSales application logic
 * ----------------------------
 * UI only: all money, validation, balance and reporting rules live in
 * core.js so they can be unit-tested. The app is deliberately dependency
 * free and works offline once installed/cached.
 */
(function () {
  "use strict";

  const Core = window.CridoCore;

  if (!Core) {
    const banner = document.createElement("div");
    banner.className = "banner error";
    banner.setAttribute("role", "alert");
    banner.textContent = "CridoSales could not start. Check that core.js loaded, then reload the page.";
    const container = document.getElementById("bannerContainer");
    if (container) container.appendChild(banner);
    return;
  }

  const STORAGE_KEY = "crido.v2.data";
  const LEGACY_SALES_KEY = "crido_sales";
  const LEGACY_PAYMENTS_KEY = "crido_payments";
  const SNAPSHOT_KEY = "crido.v2.pre_restore";
  const RECOVERY_KEY = "crido.v2.recovery";
  const APP_VERSION = "2.0.0";

  let sales = [];
  let payments = [];
  let business = Core.normalizeBusiness(null);

  let storageAvailable = true;
  let storageBannerVisible = false;
  let recoveryRaw = null;
  let preRestoreSnapshot = null;

  let activeCustomer = null;
  let activeCustomerTab = "credit";
  let editingSaleId = null;
  let receiptSaleId = null;

  let historyDate = Core.todayKey();
  let reportMonth = Core.todayKey().slice(0, 7);

  let activeModal = null;
  let modalReturnFocus = null;
  let pendingConfirm = null;

  /* ---------- small helpers ---------- */

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHTML(value) {
    return String(value == null ? "" : value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  /* encode values for HTML attributes without relying on HTML escaping */
  function attr(value) {
    return encodeURIComponent(String(value == null ? "" : value));
  }

  function money(value) {
    return Core.money(value);
  }

  function focusField(id) {
    const field = $(id);
    if (!field) return;
    field.focus();
    if (typeof field.select === "function") field.select();
  }

  function markInvalid(id, isInvalid) {
    const field = $(id);
    if (!field) return;
    if (isInvalid) field.setAttribute("aria-invalid", "true");
    else field.removeAttribute("aria-invalid");
  }

  function clearInvalid(ids) {
    const defaults = [
      "itemName", "itemPrice", "custName",
      "editItemName", "editItemPrice", "editCustName",
      "paymentCustomer", "paymentAmount"
    ];
    (ids || defaults).forEach((id) => markInvalid(id, false));
  }

  function toast(message, type) {
    const container = $("toastContainer");
    if (!container) return;

    const element = document.createElement("div");
    element.className = "toast" + (type ? " " + type : "");
    element.textContent = message;
    container.appendChild(element);

    while (container.children.length > 3) {
      container.removeChild(container.firstElementChild);
    }

    setTimeout(() => {
      element.classList.add("hide");
      setTimeout(() => element.remove(), 300);
    }, 2600);
  }

  function showBanner(options) {
    const container = $("bannerContainer");
    if (!container) return;

    const banner = document.createElement("div");
    banner.className = "banner " + (options.tone || "info") + (options.storage ? " storage-banner" : "");
    banner.setAttribute("role", "status");

    const text = document.createElement("p");
    text.textContent = options.message;
    banner.appendChild(text);

    if (options.actionLabel && typeof options.onAction === "function") {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "banner-action";
      button.textContent = options.actionLabel;
      button.addEventListener("click", options.onAction);
      banner.appendChild(button);
    }

    container.appendChild(banner);
  }

  function removeStorageBanner() {
    const container = $("bannerContainer");
    if (!container) return;
    container.querySelectorAll(".storage-banner").forEach((banner) => banner.remove());
    storageBannerVisible = false;
  }

  function showStorageBanner(error) {
    if (storageBannerVisible) return;
    storageBannerVisible = true;

    const quotaError = /quota|capacity/i.test(String(error || ""));
    showBanner({
      tone: "warning",
      storage: true,
      message: quotaError
        ? "Browser storage is full. Export a backup now. Changes made after the last successful save may not be stored."
        : "This browser is not allowing local saving. Data will stay in this tab only and may be lost when you close it. Export a backup regularly.",
      actionLabel: "Export backup",
      onAction: exportBackup
    });
  }

  /* ---------- storage ---------- */

  function safeGetItem(key) {
    try {
      return { ok: true, value: window.localStorage.getItem(key) };
    } catch (error) {
      return { ok: false, value: null, error: error };
    }
  }

  function safeSetItem(key, value) {
    try {
      window.localStorage.setItem(key, value);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error };
    }
  }

  function safeRemoveItem(key) {
    try {
      window.localStorage.removeItem(key);
    } catch (error) {
      /* Ignore; the next save will surface the problem. */
    }
  }

  function persist() {
    const payload = Core.buildBackup({ sales: sales, payments: payments, business: business });
    const result = safeSetItem(STORAGE_KEY, JSON.stringify(payload));

    if (result.ok) {
      storageAvailable = true;
      removeStorageBanner();
      return true;
    }

    storageAvailable = false;
    showStorageBanner(result.error);
    return false;
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = "noopener";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function downloadText(content, filename, type) {
    downloadBlob(new Blob([content], { type: type }), filename);
  }

  function downloadRecovery() {
    const content = recoveryRaw || safeGetItem(RECOVERY_KEY).value;
    if (!content) {
      toast("No recovery copy is available.", "error");
      return;
    }
    downloadText(content, "cridosales-recovery-" + Core.todayKey() + ".txt", "text/plain");
    toast("Recovery download started.", "success");
  }

  function loadState() {
    const stored = safeGetItem(STORAGE_KEY);

    if (!stored.ok) {
      storageAvailable = false;
      showStorageBanner(stored.error);
      return;
    }

    if (stored.value !== null) {
      const parsed = Core.parseStoredState(stored.value);
      if (parsed) {
        sales = parsed.sales;
        payments = parsed.payments;
        business = parsed.business;
        safeRemoveItem(RECOVERY_KEY);
        return;
      }

      recoveryRaw = stored.value;
      safeSetItem(RECOVERY_KEY, stored.value);
      sales = [];
      payments = [];
      business = Core.normalizeBusiness(null);

      showBanner({
        tone: "error",
        message: "Saved data could not be read, so the app started empty. A raw copy has been saved for recovery.",
        actionLabel: "Download recovery copy",
        onAction: downloadRecovery
      });
      return;
    }

    const legacySales = safeGetItem(LEGACY_SALES_KEY);
    const legacyPayments = safeGetItem(LEGACY_PAYMENTS_KEY);

    if (!legacySales.ok || !legacyPayments.ok) {
      storageAvailable = false;
      showStorageBanner(legacySales.error || legacyPayments.error);
      return;
    }

    if (legacySales.value === null && legacyPayments.value === null) return;

    let legacySalesData = [];
    let legacyPaymentsData = [];
    const issues = [];

    try {
      legacySalesData = legacySales.value ? JSON.parse(legacySales.value) : [];
      legacyPaymentsData = legacyPayments.value ? JSON.parse(legacyPayments.value) : [];
    } catch (error) {
      issues.push("Saved data was not valid JSON.");
    }

    if (!Array.isArray(legacySalesData) || !Array.isArray(legacyPaymentsData)) {
      issues.push("Saved data was not in the expected list format.");
    }

    if (issues.length > 0) {
      /* Leave legacy data untouched rather than overwriting it. */
      showBanner({
        tone: "error",
        message: "Could not read the old saved data, so it was left untouched. Export a backup or fix the saved data before resetting."
      });
      return;
    }

    const migrated = Core.migrateLegacyState(legacySalesData, legacyPaymentsData);
    sales = migrated.sales;
    payments = migrated.payments;

    if (migrated.issues.length > 0) {
      showBanner({
        tone: "warning",
        message: "Migrated " + migrated.sales.length + " sale(s) and " +
          migrated.payments.length + " payment(s), but skipped " +
          migrated.issues.length + " invalid record(s)."
      });
    }

    if (migrated.issues.length === 0 && persist()) {
      safeRemoveItem(LEGACY_SALES_KEY);
      safeRemoveItem(LEGACY_PAYMENTS_KEY);
    }
  }

  function commit() {
  persist();
  render();
}

/* ---------- rendering ---------- */

  function render() {
    renderSales();
    renderDebtors();
    renderSummary();
    renderHistory();
    renderPayments();
    renderReports();
    refreshUndoButton();
  }

  function renderSales() {
    const list = $("salesList");
    if (!list) return;

    const today = Core.todayKey();
    const todaySales = sales.filter((sale) => sale.date === today);

    $("salesCount").textContent = String(todaySales.length);
    list.innerHTML = "";

    if (todaySales.length === 0) {
      list.innerHTML = '<div class="empty">No sales recorded today. Record your first sale above.</div>';
      return;
    }

    todaySales.slice().reverse().forEach((item) => {
      const badge = item.debt
        ? '<span class="badge credit">Credit</span>'
        : '<span class="badge cash">Cash</span>';

      const row = document.createElement("div");
      row.className = "item";
      row.innerHTML =
        '<div class="item-info">' +
          '<div class="item-name">' + escapeHTML(item.name) + badge + '</div>' +
          '<div class="item-customer">' + escapeHTML(item.cust) + ' · ' + escapeHTML(item.time) + '</div>' +
        '</div>' +
        '<div class="item-right">' +
          '<div class="item-price">' + money(item.price) + '</div>' +
          '<button type="button" class="icon-button receipt-button" data-action="receipt" data-id="' + attr(item.id) + '" aria-label="View receipt for ' + escapeHTML(item.name) + '">🧾</button>' +
          '<button type="button" class="icon-button edit-button" data-action="edit-sale" data-id="' + attr(item.id) + '" aria-label="Edit sale for ' + escapeHTML(item.name) + '">✎</button>' +
          '<button type="button" class="icon-button delete-button" data-action="delete-sale" data-id="' + attr(item.id) + '" aria-label="Delete sale for ' + escapeHTML(item.name) + '">✕</button>' +
        '</div>';
      list.appendChild(row);
    });
  }

  function renderDebtors() {
    const list = $("debtList");
    if (!list) return;

    const search = $("searchCustomer").value.trim().toLowerCase();

    const namesByKey = new Map();
    sales.forEach((sale) => {
      if (!sale.debt) return;
      const key = Core.normalizeName(sale.cust);
      if (!namesByKey.has(key)) namesByKey.set(key, sale.cust.trim());
    });

    const debtors = Array.from(namesByKey.values())
      .map((customer) => ({
        customer: customer,
        balance: Core.getCustomerBalance(sales, payments, customer)
      }))
      .filter((entry) => entry.balance > 0)
      .sort((a, b) => b.balance - a.balance || a.customer.localeCompare(b.customer));

    const datalist = $("debtorOptions");
    if (datalist) {
      datalist.innerHTML = "";
      debtors.forEach((entry) => {
        const option = document.createElement("option");
        option.value = entry.customer;
        datalist.appendChild(option);
      });
    }

    const visible = debtors.filter((entry) => entry.customer.toLowerCase().includes(search));

    $("debtorCount").textContent = String(visible.length);
    list.innerHTML = "";

    if (visible.length === 0) {
      list.innerHTML = '<div class="empty">No outstanding debts found.</div>';
      return;
    }

    visible.forEach((entry) => {
      const row = document.createElement("div");
      row.className = "debtor";
      row.innerHTML =
        '<div class="debtor-top">' +
          '<span class="debtor-name">' + escapeHTML(entry.customer) + '</span>' +
          '<span class="owing">' + money(entry.balance) + '</span>' +
        '</div>' +
        '<div class="debtor-actions">' +
          '<button type="button" class="small-button" data-action="fill-payment" data-customer="' + attr(entry.customer) + '">Record payment</button>' +
          '<button type="button" class="small-button view-button" data-action="view-customer" data-customer="' + attr(entry.customer) + '">View</button>' +
        '</div>';
      list.appendChild(row);
    });
  }

  function renderSummary() {
    const today = Core.todayKey();
    const todaySales = sales.filter((sale) => sale.date === today);

    const total = Core.round2(todaySales.reduce((sum, sale) => sum + Core.toFiniteNumber(sale.price), 0));
    const credit = Core.round2(todaySales
      .filter((sale) => sale.debt)
      .reduce((sum, sale) => sum + Core.toFiniteNumber(sale.price), 0));

    const namesByKey = new Map();
    sales.forEach((sale) => {
      if (!sale.debt) return;
      const key = Core.normalizeName(sale.cust);
      if (!namesByKey.has(key)) namesByKey.set(key, sale.cust.trim());
    });

    let totalOwed = 0;
    namesByKey.forEach((customer) => {
      const balance = Core.getCustomerBalance(sales, payments, customer);
      if (balance > 0) totalOwed = Core.round2(totalOwed + balance);
    });

    $("todayTotal").textContent = money(total);
    $("todayDebt").textContent = money(credit);
    $("totalOwed").textContent = money(totalOwed);
  }

  function renderHistory() {
    const list = $("historyList");
    if (!list) return;

    const searchInput = $("searchHistory");
    const query = searchInput ? searchInput.value.trim() : "";
    const jumpInput = $("jumpDate");

    if (jumpInput && !query && jumpInput.value !== historyDate) {
      jumpInput.value = historyDate;
    }

    let daySales;

    if (query) {
      const lower = query.toLowerCase();
      daySales = sales.filter((sale) =>
        (sale.name && sale.name.toLowerCase().indexOf(lower) !== -1) ||
        (sale.cust && sale.cust.toLowerCase().indexOf(lower) !== -1)
      );
      $("historyDate").textContent = "Results for \"" + query + "\"";
    } else {
      daySales = sales.filter((sale) => sale.date === historyDate);
      $("historyDate").textContent = Core.formatDateKey(historyDate);
    }

    $("historyCount").textContent = String(daySales.length);

    const total = Core.round2(daySales.reduce((sum, sale) => sum + Core.toFiniteNumber(sale.price), 0));
    const credit = Core.round2(daySales
      .filter((sale) => sale.debt)
      .reduce((sum, sale) => sum + Core.toFiniteNumber(sale.price), 0));

    $("historyTotal").textContent = money(total);
    $("historyDebt").textContent = money(credit);
    $("historyCash").textContent = money(Core.round2(total - credit));

    list.innerHTML = "";

    if (daySales.length === 0) {
      list.innerHTML = '<div class="empty">' +
        (query ? "No sales match that search." : "No sales recorded on this day.") +
        '</div>';
      return;
    }

    daySales.slice().reverse().forEach((item) => {
      const badge = item.debt
        ? '<span class="badge credit">Credit</span>'
        : '<span class="badge cash">Cash</span>';

      const row = document.createElement("div");
      row.className = "item";
      row.innerHTML =
        '<div class="item-info">' +
          '<div class="item-name">' + escapeHTML(item.name) + badge + '</div>' +
          '<div class="item-customer">' + escapeHTML(item.cust) + ' · ' + escapeHTML(Core.formatDateTime(item.date, item.time)) + '</div>' +
        '</div>' +
        '<div class="item-right">' +
          '<div class="item-price">' + money(item.price) + '</div>' +
          '<button type="button" class="icon-button receipt-button" data-action="receipt" data-id="' + attr(item.id) + '" aria-label="View receipt for ' + escapeHTML(item.name) + '">🧾</button>' +
          '<button type="button" class="icon-button edit-button" data-action="edit-sale" data-id="' + attr(item.id) + '" aria-label="Edit sale for ' + escapeHTML(item.name) + '">✎</button>' +
          '<button type="button" class="icon-button delete-button" data-action="delete-sale" data-id="' + attr(item.id) + '" aria-label="Delete sale for ' + escapeHTML(item.name) + '">✕</button>' +
        '</div>';
      list.appendChild(row);
    });
  }

  function renderPayments() {
    const list = $("paymentList");
    if (!list) return;

    $("paymentCount").textContent = String(payments.length);
    list.innerHTML = "";

    if (payments.length === 0) {
      list.innerHTML = '<div class="empty">No payments recorded yet.</div>';
      return;
    }

    payments.slice().reverse().forEach((item) => {
      const row = document.createElement("div");
      row.className = "item payment-item";
      row.innerHTML =
        '<div class="item-info">' +
          '<div class="item-name">' + escapeHTML(item.customer) + ' <span class="badge paid-badge">Payment</span></div>' +
          '<div class="item-customer">' + escapeHTML(Core.formatDateTime(item.date, item.time)) + '</div>' +
        '</div>' +
        '<div class="item-right">' +
          '<div class="item-price paid">' + money(item.amount) + '</div>' +
          '<button type="button" class="icon-button delete-button" data-action="delete-payment" data-id="' + attr(item.id) + '" aria-label="Delete payment from ' + escapeHTML(item.customer) + '">✕</button>' +
        '</div>';
      list.appendChild(row);
    });
  }

  function renderReports() {
    const monthElement = $("reportMonth");
    if (!monthElement) return;

    monthElement.textContent = Core.formatDateKey(reportMonth + "-01", {
      month: "long",
      year: "numeric"
    });

    const summary = Core.getMonthlySummary(sales, payments, reportMonth);

    $("reportCount").textContent = summary.saleCount + (summary.saleCount === 1 ? " sale" : " sales");
    $("reportTotal").textContent = money(summary.totalSales);
    $("reportDebt").textContent = money(summary.creditSales);
    $("reportCash").textContent = money(summary.cashSales);
    $("reportPayments").textContent = money(summary.paymentsIn);

    renderReportInsights(summary);
  }

  function renderReportInsights(summary) {
    const box = $("reportInsights");
    if (!box) return;

    box.innerHTML = "";

    box.appendChild(buildInsightCard(
      "Top items this month",
      summary.topItems.slice(0, 5).map((item) => ({
        label: item.name,
        meta: item.count + (item.count === 1 ? " sale" : " sales"),
        value: money(item.amount)
      })),
      "No sales yet this month."
    ));

    box.appendChild(buildInsightCard(
      "Top debtors this month",
      summary.topDebtors.slice(0, 5).map((debtor) => ({
        label: debtor.name,
        meta: "credit given",
        value: money(debtor.amount)
      })),
      "No credit sales this month."
    ));
  }

  function buildInsightCard(title, rows, emptyText) {
    const card = document.createElement("div");
    card.className = "card insight-card";

    let html = "<h3>" + escapeHTML(title) + "</h3>";

    if (rows.length === 0) {
      html += '<div class="empty">' + escapeHTML(emptyText) + '</div>';
    } else {
      html += '<div class="insight-list">';
      rows.forEach((row) => {
        html +=
          '<div class="insight-row">' +
            '<div class="insight-info">' +
              '<div class="insight-label">' + escapeHTML(row.label) + '</div>' +
              '<div class="insight-meta">' + escapeHTML(row.meta) + '</div>' +
            '</div>' +
            '<div class="insight-value">' + escapeHTML(row.value) + '</div>' +
          '</div>';
      });
      html += '</div>';
    }

    card.innerHTML = html;
    return card;
  }

  function renderCustomerModal() {
    if (!activeCustomer) return;

    const body = $("customerModalBody");
    const key = Core.normalizeName(activeCustomer);
    const balance = Core.getCustomerBalance(sales, payments, activeCustomer);
    $("customerModalBalance").textContent = money(balance);

    if (activeCustomerTab === "credit") {
      const items = sales.filter((sale) =>
        sale.debt && Core.normalizeName(sale.cust) === key
      );

      if (items.length === 0) {
        body.innerHTML = '<div class="empty">No credit sales for this customer.</div>';
        return;
      }

      body.innerHTML = items.slice().reverse().map((sale) =>
        '<div class="item">' +
          '<div class="item-info">' +
            '<div class="item-name">' + escapeHTML(sale.name) + '</div>' +
            '<div class="item-customer">' + escapeHTML(Core.formatDateTime(sale.date, sale.time)) + '</div>' +
          '</div>' +
          '<div class="item-right">' +
            '<div class="item-price">' + money(sale.price) + '</div>' +
          '</div>' +
        '</div>'
      ).join("");
      return;
    }

    const items = payments.filter((payment) => Core.normalizeName(payment.customer) === key);

    if (items.length === 0) {
      body.innerHTML = '<div class="empty">No payments recorded for this customer.</div>';
      return;
    }

    body.innerHTML = items.slice().reverse().map((payment) =>
      '<div class="item">' +
        '<div class="item-info">' +
          '<div class="item-name">Payment <span class="badge paid-badge">Received</span></div>' +
          '<div class="item-customer">' + escapeHTML(Core.formatDateTime(payment.date, payment.time)) + '</div>' +
        '</div>' +
        '<div class="item-right">' +
          '<div class="item-price paid">' + money(payment.amount) + '</div>' +
        '</div>' +
      '</div>'
    ).join("");
  }

  function setCustomerTab(tab) {
    activeCustomerTab = tab === "payments" ? "payments" : "credit";

    const creditTab = $("tabCredit");
    const paymentsTab = $("tabPayments");

    if (creditTab) {
      creditTab.classList.toggle("active", activeCustomerTab === "credit");
      creditTab.setAttribute("aria-pressed", activeCustomerTab === "credit" ? "true" : "false");
    }

    if (paymentsTab) {
      paymentsTab.classList.toggle("active", activeCustomerTab === "payments");
      paymentsTab.setAttribute("aria-pressed", activeCustomerTab === "payments" ? "true" : "false");
    }

    renderCustomerModal();
  }

  /* ---------- forms ---------- */

  function syncSaleType() {
    const form = $("saleForm");
    if (!form) return;

    const isCredit = form.saleType.value === "credit";
    const creditFields = $("creditFields");

    if (creditFields) creditFields.hidden = !isCredit;

    const customer = $("custName");
    if (customer) {
      if (isCredit) {
        customer.required = true;
        customer.setAttribute("aria-required", "true");
      } else {
        customer.required = false;
        customer.removeAttribute("aria-required");
      }
    }

    const hint = $("saleFormHint");
    if (hint) {
      hint.textContent = isCredit
        ? "Credit sales create an outstanding balance for the customer."
        : "Cash sales are recorded immediately.";
    }
  }

  function onSaleSubmit(event) {
    event.preventDefault();
    clearInvalid();

    const form = event.currentTarget;
    const isCredit = form.saleType.value === "credit";
    const name = $("itemName").value.trim();
    const price = Core.toFiniteNumber($("itemPrice").value.trim());
    const customer = $("custName").value.trim();

    let invalidId = "";
    let message = "";

    if (!name) {
      invalidId = "itemName";
      message = "Enter the item name.";
    } else if (!Number.isFinite(price) || price <= 0) {
      invalidId = "itemPrice";
      message = "Enter a valid price greater than zero.";
    } else if (isCredit && !customer) {
      invalidId = "custName";
      message = "Enter the customer's name for a credit sale.";
    }

    if (message) {
      markInvalid(invalidId, true);
      toast(message, "error");
      focusField(invalidId);
      return;
    }

    try {
      sales.push(Core.normalizeSale({
        id: Core.createId(),
        name: name,
        price: price,
        cust: customer,
        debt: isCredit,
        date: Core.todayKey(),
        time: Core.currentTime()
      }));

      $("itemName").value = "";
      $("itemPrice").value = "";
      $("custName").value = "";
      clearInvalid();

      const cashOption = form.querySelector('input[name="saleType"][value="cash"]');
      if (cashOption) cashOption.checked = true;
      syncSaleType();

      commit();
      toast(isCredit ? "Credit sale recorded." : "Cash sale recorded.", "success");
      $("itemName").focus();
    } catch (error) {
      toast(error.message || "Could not record the sale.", "error");
    }
  }

  function onPaymentSubmit(event) {
    event.preventDefault();
    clearInvalid();

    const customer = $("paymentCustomer").value.trim();
    const amount = Core.toFiniteNumber($("paymentAmount").value.trim());
    const check = Core.canRecordPayment(sales, payments, customer, amount);

    if (!check.ok) {
      if (!customer) markInvalid("paymentCustomer", true);
      if (!(Number.isFinite(amount) && amount > 0)) markInvalid("paymentAmount", true);
      toast(check.message, "error");
      if (!customer) focusField("paymentCustomer");
      else if (!(Number.isFinite(amount) && amount > 0)) focusField("paymentAmount");
      return;
    }

    try {
      payments.push(Core.normalizePayment({
        id: Core.createId(),
        customer: customer,
        amount: amount,
        date: Core.todayKey(),
        time: Core.currentTime()
      }));

      $("paymentCustomer").value = "";
      $("paymentAmount").value = "";
      clearInvalid();
      commit();
      toast("Payment recorded.", "success");
      $("paymentCustomer").focus();
    } catch (error) {
      toast(error.message || "Could not record the payment.", "error");
    }
  }

  function onBusinessSubmit(event) {
    event.preventDefault();

    const name = $("businessName").value.trim();
    if (!name) {
      toast("Enter the business name.", "error");
      $("businessName").focus();
      return;
    }

    business = Core.normalizeBusiness({
      name: name,
      phone: $("businessPhone").value,
      address: $("businessAddress").value
    });

    commit();
    toast("Business details saved.", "success");
  }

  function onEditSubmit(event) {
    event.preventDefault();

    const sale = sales.find((item) => item.id === editingSaleId);
    if (!sale) {
      closeModal();
      return;
    }

    clearInvalid(["editItemName", "editItemPrice", "editCustName"]);

    const name = $("editItemName").value.trim();
    const price = Core.toFiniteNumber($("editItemPrice").value.trim());
    const customer = $("editCustName").value.trim();

    let invalidId = "";
    let message = "";

    if (!name) {
      invalidId = "editItemName";
      message = "Enter the item name.";
    } else if (!Number.isFinite(price) || price <= 0) {
      invalidId = "editItemPrice";
      message = "Enter a valid price greater than zero.";
    } else if (sale.debt && !customer) {
      invalidId = "editCustName";
      message = "Enter the customer's name for this credit sale.";
    }

    if (message) {
      markInvalid(invalidId, true);
      toast(message, "error");
      focusField(invalidId);
      return;
    }

    if (sale.debt) {
      const check = Core.canEditCreditSale(sales, payments, sale, {
        price: price,
        customer: customer
      });

      if (!check.ok) {
        toast(check.message, "error");
        focusField("editCustName");
        return;
      }
    }

    sale.name = name;
    sale.price = price;
    if (sale.debt) sale.cust = customer;

    commit();
    closeModal();
    toast("Sale updated.", "success");
  }

  /* ---------- customer / edit / receipt modals ---------- */

  function openCustomer(customer) {
    activeCustomer = customer;
    $("customerModalName").textContent = customer;
    setCustomerTab("credit");
    openModal($("customerModal"));
  }

  function openEditSale(id) {
    const sale = sales.find((item) => item.id === id);
    if (!sale) return;

    editingSaleId = id;
    $("editItemName").value = sale.name;
    $("editItemPrice").value = String(sale.price);
    $("editCustName").value = sale.debt ? sale.cust : "";
    $("editCustName").disabled = !sale.debt;
    $("editTypeHint").textContent = sale.debt
      ? "Credit sale — the customer is required."
      : "Cash sale — the customer field is not used.";

    clearInvalid(["editItemName", "editItemPrice", "editCustName"]);
    openModal($("editModal"));
  }

  function openReceipt(id) {
    const sale = sales.find((item) => item.id === id);
    if (!sale) {
      toast("That sale is no longer available.", "error");
      return;
    }

    receiptSaleId = id;
    const receiptNumber = "RCP-" + sale.date.replace(/-/g, "").slice(-6) + "-" +
      String(sale.id).slice(-6).toUpperCase();

    $("receiptBody").innerHTML =
      '<div class="receipt" id="receiptPrint">' +
        '<div class="receipt-head">' +
          '<h2>' + escapeHTML(business.name) + '</h2>' +
          (business.phone ? '<p>' + escapeHTML(business.phone) + '</p>' : '') +
          (business.address ? '<p>' + escapeHTML(business.address) + '</p>' : '') +
          '<p>Sales receipt</p>' +
        '</div>' +
        '<div class="receipt-meta"><span>Receipt</span><strong>' + escapeHTML(receiptNumber) + '</strong></div>' +
        '<div class="receipt-line"><span>Item</span><strong>' + escapeHTML(sale.name) + '</strong></div>' +
        '<div class="receipt-line"><span>Customer</span><strong>' + escapeHTML(sale.debt ? sale.cust : "Cash") + '</strong></div>' +
        '<div class="receipt-line"><span>Type</span><strong>' + (sale.debt ? "Credit" : "Cash") + '</strong></div>' +
        '<div class="receipt-line"><span>Date</span><strong>' + escapeHTML(Core.formatDateKey(sale.date)) + ' · ' + escapeHTML(sale.time) + '</strong></div>' +
        (sale.debt
          ? '<div class="receipt-line"><span>Customer balance</span><strong>' + money(Core.getCustomerBalance(sales, payments, sale.cust)) + '</strong></div>'
          : '') +
        '<div class="receipt-line"><span>Status</span><strong>' + (sale.debt ? "Recorded on credit" : "Paid in full") + '</strong></div>' +
        '<div class="receipt-total"><span>Amount</span><strong>' + money(sale.price) + '</strong></div>' +
        '<p class="receipt-foot">' +
          (sale.debt
            ? "This sale was recorded on credit. Please collect payment at your convenience."
            : "Thank you for your business!") +
          "<br>Built @ Cridonix Technologies" +
        '</p>' +
      '</div>';

    openModal($("receiptModal"));
  }

  /* ---------- deletes / updates ---------- */

  async function deleteSale(id) {
    const sale = sales.find((item) => item.id === id);
    if (!sale) return;

    const check = Core.canDeleteSale(sales, payments, sale);
    if (!check.ok) {
      toast(check.message + " Settle or remove the related payments first.", "error");
      return;
    }

    const confirmed = await showConfirm({
      title: "Delete sale?",
      message: "Delete \"" + sale.name + "\" (" + money(sale.price) + ")" +
        (sale.debt ? " from " + sale.cust : "") + "? This cannot be undone.",
      confirmText: "Delete sale",
      danger: true
    });
    if (!confirmed) return;

    sales = sales.filter((item) => item.id !== id);
    commit();
    toast("Sale deleted.", "success");
  }

  async function deletePayment(id) {
    const payment = payments.find((item) => item.id === id);
    if (!payment) return;

    const confirmed = await showConfirm({
      title: "Delete payment?",
      message: "Delete the payment of " + money(payment.amount) + " from \"" + payment.customer + "\"? This cannot be undone.",
      confirmText: "Delete payment",
      danger: true
    });
    if (!confirmed) return;

    payments = payments.filter((item) => item.id !== id);
    commit();
    toast("Payment deleted.", "success");
  }

  /* ---------- backups ---------- */

  function exportBackup() {
    const payload = Core.buildBackup({ sales: sales, payments: payments, business: business });
    downloadText(JSON.stringify(payload, null, 2), "cridosales-backup-" + Core.todayKey() + ".json", "application/json");
    toast("Backup downloaded.", "success");
  }

  function exportCsv() {
    if (sales.length === 0 && payments.length === 0) {
      toast("There is no data to export yet.", "error");
      return;
    }

    const csv = "\ufeff" + Core.buildSalesCsv(sales, payments);
    downloadBlob(new Blob([csv], { type: "text/csv;charset=utf-8;" }), "cridosales-" + Core.todayKey() + ".csv");
    toast("CSV exported.", "success");
  }

  function readFileText(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error || new Error("Could not read file."));
      reader.readAsText(file);
    });
  }

  function getSnapshot() {
    if (preRestoreSnapshot) return preRestoreSnapshot;

    const stored = safeGetItem(SNAPSHOT_KEY);
    if (!stored.ok || stored.value === null) return null;

    const parsed = Core.parseStoredState(stored.value);
    return parsed || null;
  }

  function refreshUndoButton() {
    const button = $("undoRestoreButton");
    if (button) button.hidden = !getSnapshot();
  }

  async function undoRestore() {
    const snapshot = getSnapshot();
    if (!snapshot) {
      toast("There is no restore to undo.", "error");
      return;
    }

    const confirmed = await showConfirm({
      title: "Undo last restore?",
      message: "Restore the data from before the most recent backup restore? Current data will be replaced.",
      confirmText: "Undo restore",
      danger: true
    });
    if (!confirmed) return;

    sales = snapshot.sales;
    payments = snapshot.payments;
    business = snapshot.business;

    if (!persist()) {
      toast("Could not save the restored data.", "error");
      return;
    }

    preRestoreSnapshot = null;
    safeRemoveItem(SNAPSHOT_KEY);
    render();
    toast("Last restore undone.", "success");
  }

  async function handleImportFile(file) {
    const input = $("importFile");
    if (!file) return;

    let text;
    try {
      text = await readFileText(file);
    } catch (error) {
      toast("Could not read that file.", "error");
      if (input) input.value = "";
      return;
    }

    let payload;
    try {
      payload = JSON.parse(text);
    } catch (error) {
      toast("That file is not valid JSON.", "error");
      if (input) input.value = "";
      return;
    }

    const result = Core.validateBackup(payload);
    if (!result.ok) {
      toast(result.error, "error");
      if (input) input.value = "";
      return;
    }

    const confirmed = await showConfirm({
      title: "Restore backup?",
      message: "Restore " + result.sales.length + " sale(s) and " +
        result.payments.length + " payment(s)? This will replace your current data.",
      confirmText: "Restore data",
      danger: true
    });

    if (!confirmed) {
      if (input) input.value = "";
      return;
    }

    const snapshot = Core.buildBackup({ sales: sales, payments: payments, business: business });
    const previous = {
      sales: sales.slice(),
      payments: payments.slice(),
      business: Core.normalizeBusiness(business)
    };

    sales = result.sales;
    payments = result.payments;
    business = result.business;

    if (!persist()) {
      sales = previous.sales;
      payments = previous.payments;
      business = previous.business;
      persist();
      toast("Could not save the restored data. Your previous data is unchanged.", "error");
      if (input) input.value = "";
      return;
    }

    preRestoreSnapshot = snapshot;
    const snapshotResult = safeSetItem(SNAPSHOT_KEY, JSON.stringify(snapshot));
    if (!snapshotResult.ok) {
      showStorageBanner(snapshotResult.error);
    }

    render();
    toast("Backup restored.", "success");
    if (input) input.value = "";
  }

  async function clearAll() {
    const confirmed = await showConfirm({
      title: "Clear all sales and debts?",
      message: "This deletes every sale, debt and payment. Business details are kept. This cannot be undone.",
      confirmText: "Delete everything",
      danger: true
    });
    if (!confirmed) return;

    sales = [];
    payments = [];
    preRestoreSnapshot = null;
    safeRemoveItem(SNAPSHOT_KEY);

    if (persist()) {
      toast("All sales and debts cleared.", "success");
    } else {
      toast("Data cleared in this tab, but the browser could not save the change.", "error");
    }

    render();
  }

  /* ---------- statements / printing ---------- */

  function copyTextFallback(text) {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.className = "copy-fallback";
    textarea.setAttribute("readonly", "");
    document.body.appendChild(textarea);
    textarea.select();

    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch (error) {
      ok = false;
    }

    textarea.remove();
    return ok;
  }

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(() => true).catch(() => copyTextFallback(text));
    }
    return Promise.resolve(copyTextFallback(text));
  }

  function shareStatement() {
    if (!activeCustomer) return;

    const text = Core.buildStatement({
      business: business,
      customer: activeCustomer,
      sales: sales,
      payments: payments,
      generatedAt: new Date().toISOString()
    });

    const finish = async () => {
      if (navigator.share) {
        try {
          await navigator.share({
            title: "CridoSales statement - " + activeCustomer,
            text: text
          });
          return;
        } catch (error) {
          if (error && error.name === "AbortError") return;
        }
      }

      const copied = await copyText(text);
      toast(
        copied ? "Statement copied to clipboard." : "Could not copy the statement.",
        copied ? "success" : "error"
      );
    };

    finish();
  }

  function printReceipt() {
    if (!$("receiptPrint")) {
      toast("There is no receipt to print.", "error");
      return;
    }
    window.print();
  }

  /* ---------- modals / confirmations ---------- */

  function openModal(modal) {
    if (!modal) return;

    if (activeModal && activeModal !== modal) {
      closeModal({ restoreFocus: false });
    }

    modalReturnFocus = document.activeElement;
    activeModal = modal;
    modal.classList.add("open");
    document.body.classList.add("has-modal");

    const focusTarget = modal.querySelector("[data-autofocus]") || modal;
    if (focusTarget && typeof focusTarget.focus === "function") focusTarget.focus();

    document.addEventListener("keydown", handleModalKeyDown, true);
  }

  function closeModal(options) {
    const opts = options || {};
    if (!activeModal) return;

    const modal = activeModal;
    activeModal = null;

    modal.classList.remove("open");
    document.body.classList.remove("has-modal");
    document.removeEventListener("keydown", handleModalKeyDown, true);

    if (opts.restoreFocus !== false) {
      const target = opts.returnFocus || modalReturnFocus;
      if (target && typeof target.focus === "function" && document.contains(target)) {
        target.focus();
      }
    }

    modalReturnFocus = null;
  }

  function handleModalKeyDown(event) {
    if (!activeModal) return;

    if (event.key === "Escape") {
      event.preventDefault();
      if (activeModal === $("confirmModal")) settleConfirm(false);
      else closeModal();
      return;
    }

    if (event.key !== "Tab") return;

    const focusable = Array.from(
      activeModal.querySelectorAll(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    ).filter((element) => element.getClientRects().length > 0);

    if (focusable.length === 0) {
      event.preventDefault();
      activeModal.focus();
      return;
    }

    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const current = document.activeElement;

    if (event.shiftKey) {
      if (current === first || !activeModal.contains(current)) {
        event.preventDefault();
        last.focus();
      }
    } else if (current === last || !activeModal.contains(current)) {
      event.preventDefault();
      first.focus();
    }
  }

  function showConfirm(options) {
    const opts = options || {};

    return new Promise((resolve) => {
      if (pendingConfirm) pendingConfirm(false);

      pendingConfirm = resolve;
      $("confirmTitle").textContent = opts.title || "Are you sure?";
      $("confirmMessage").textContent = opts.message || "";

      const okButton = $("confirmOkButton");
      okButton.textContent = opts.confirmText || "Confirm";
      okButton.classList.toggle("danger-solid", Boolean(opts.danger));
      okButton.classList.toggle("primary-solid", !opts.danger);

      openModal($("confirmModal"));
    });
  }

  function settleConfirm(value) {
    const resolve = pendingConfirm;
    pendingConfirm = null;
    closeModal();
    if (resolve) resolve(value);
  }

  /* ---------- navigation / history ---------- */

  function changeHistoryDay(offset) {
    const parts = historyDate.split("-").map(Number);
    const date = new Date(parts[0], parts[1] - 1, parts[2]);
    date.setDate(date.getDate() + offset);

    historyDate = Core.dateKeyFrom(date);

    const search = $("searchHistory");
    if (search) search.value = "";

    renderHistory();
  }

  function jumpToDate(value) {
    if (value && !Core.isValidDateKey(value)) {
      toast("Choose a valid date.", "error");
      return;
    }

    historyDate = value ? value : Core.todayKey();

    const search = $("searchHistory");
    if (search) search.value = "";

    const jumpInput = $("jumpDate");
    if (jumpInput) jumpInput.value = value ? value : "";

    renderHistory();
  }

  function changeReportMonth(offset) {
    const parts = reportMonth.split("-").map(Number);
    const date = new Date(parts[0], parts[1] - 1, 1);
    date.setMonth(date.getMonth() + offset);

    reportMonth = String(date.getFullYear()) + "-" + String(date.getMonth() + 1).padStart(2, "0");
    renderReports();
  }

  /* ---------- service worker ---------- */

  function applyUpdateAndReload() {
    if (!("serviceWorker" in navigator) || !navigator.serviceWorker.controller) {
      window.location.reload();
      return;
    }

    navigator.serviceWorker.getRegistration().then((registration) => {
      if (!registration || !registration.waiting) {
        window.location.reload();
        return;
      }

      let done = false;
      const reload = () => {
        if (done) return;
        done = true;
        window.location.reload();
      };

      navigator.serviceWorker.addEventListener("controllerchange", reload, { once: true });
      registration.waiting.postMessage({ type: "SKIP_WAITING" });
      setTimeout(reload, 4000);
    }).catch(() => window.location.reload());
  }

  function registerServiceWorker() {
    if (!("serviceWorker" in navigator) || !window.isSecureContext) return;

    window.addEventListener("load", () => {
      navigator.serviceWorker.register("sw.js", { updateViaCache: "none" })
        .then((registration) => {
          registration.addEventListener("updatefound", () => {
            const installing = registration.installing;
            if (!installing) return;

            installing.addEventListener("statechange", () => {
              if (installing.state === "installed" && navigator.serviceWorker.controller) {
                showBanner({
                  tone: "info",
                  message: "A new version of CridoSales is available.",
                  actionLabel: "Reload",
                  onAction: applyUpdateAndReload
                });
              }
            });
          });

          registration.update().catch(() => {});
        })
        .catch(() => {
          /* Offline/file usage: the app still works without a cached shell. */
        });
    });
  }

  /* ---------- events ---------- */

  function handleAction(action, target) {
    switch (action) {
      case "receipt":
        openReceipt(target.id);
        break;
      case "edit-sale":
        openEditSale(target.id);
        break;
      case "delete-sale":
        deleteSale(target.id);
        break;
      case "delete-payment":
        deletePayment(target.id);
        break;
      case "view-customer":
        openCustomer(target.customer);
        break;
      case "fill-payment":
        fillPayment(target.customer);
        break;
      case "customer-tab":
        setCustomerTab(target.tab);
        break;
      case "export-backup":
        exportBackup();
        break;
      case "export-csv":
        exportCsv();
        break;
      case "restore-backup":
        if ($("importFile")) $("importFile").click();
        break;
      case "undo-restore":
        undoRestore();
        break;
      case "clear-all":
        clearAll();
        break;
      case "share-statement":
        shareStatement();
        break;
      case "print-receipt":
        printReceipt();
        break;
      case "history-prev":
        changeHistoryDay(-1);
        break;
      case "history-next":
        changeHistoryDay(1);
        break;
      case "jump-today":
        jumpToDate("");
        break;
      case "report-prev":
        changeReportMonth(-1);
        break;
      case "report-next":
        changeReportMonth(1);
        break;
      case "reload-app":
        window.location.reload();
        break;
      default:
        break;
    }
  }

  function fillPayment(customer) {
    const input = $("paymentCustomer");
    if (!input) return;

    input.value = customer;
    markInvalid("paymentCustomer", false);

    const form = $("paymentForm");
    const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
    if (form && form.scrollIntoView) form.scrollIntoView({ behavior: behavior, block: "center" });
    $("paymentAmount").focus();
  }

  function handleClick(event) {
    const target = event.target.closest("[data-action]");
    if (!target || target.disabled) return;

    const action = target.dataset.action;

    if (action === "close-modal") {
      if (activeModal === $("editModal")) editingSaleId = null;
      if (activeModal === $("receiptModal")) receiptSaleId = null;
      closeModal();
      return;
    }

    if (action === "confirm-cancel") {
      settleConfirm(false);
      return;
    }

    if (action === "confirm-ok") {
      settleConfirm(true);
      return;
    }

    handleAction(action, {
      id: target.dataset.id ? decodeURIComponent(target.dataset.id) : null,
      customer: target.dataset.customer ? decodeURIComponent(target.dataset.customer) : null,
      tab: target.dataset.tab
    });
  }

  function bindEvents() {
    $("saleForm").addEventListener("submit", onSaleSubmit);
    $("paymentForm").addEventListener("submit", onPaymentSubmit);
    $("editForm").addEventListener("submit", onEditSubmit);
    $("businessForm").addEventListener("submit", onBusinessSubmit);

    $("saleForm").addEventListener("change", (event) => {
      if (event.target.name === "saleType") syncSaleType();
    });

    $("searchHistory").addEventListener("input", renderHistory);
    $("searchCustomer").addEventListener("input", renderDebtors);

    $("importFile").addEventListener("change", (event) => {
      handleImportFile(event.target.files && event.target.files[0]);
    });

    document.addEventListener("click", handleClick);

    document.addEventListener("click", (event) => {
      const overlay = event.target.closest(".modal-overlay");
      if (!overlay || event.target !== overlay) return;
      if (overlay.id === "confirmModal") settleConfirm(false);
      else closeModal();
    });
  }

  /* ---------- start ---------- */

  function init() {
    $("todayDate").textContent = new Date().toLocaleDateString("en-NG", {
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric"
    });
    $("appVersion").textContent = "v" + APP_VERSION;

    loadState();
    syncSaleType();
    bindEvents();
    render();
    registerServiceWorker();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();