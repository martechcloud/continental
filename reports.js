/* =========================================================
   C-Bazaar – Admin: Reports
   Section 1 – Profit margin (margin is always on the C-Bazaar SELLING price):

   Card 1 · Average C-Bazaar margin
     Products: shown on Daily Deals, price > 0, purchase price set (inventory/purchase).
     margin = (price − purchase) ÷ price × 100 per product (negative = loss, still counted)
     card   = plain average of those margins (every product counts equally).

   Card 2 · Weighted average margin, last 30 days
     Orders placed from midnight 29 days ago until now, status Delivered / Payment pending /
     Partial payment / Completed ("order placed" can still change → left out).
     Per item line: sale = billed line total (₹0 lines skipped); packs = from the tag, like
     the bill ("3" = 3 packs, "300g" of a 100g pack = 3 packs); cost = packs × TODAY's
     purchase price. No purchase price / packs unknown → "not counted" (shown).
     card = (Σ sales − Σ cost) ÷ Σ sales × 100.

   Section 2 – This month (1st, midnight → now), stock valued at TODAY's purchase price
   (value = qty ÷ pack quantity × purchase price per pack):
     Opening (1st)  = per product: today's stock − purchased + wasted + delivered this month
                      (logs: purchase / wastage; orders delivered this month: stockDeducted)
     Purchases      = bill amounts of this month's purchase logs (what was actually paid)
     Total          = opening + purchases
     Closing (today)= today's stock (below zero counts as 0, listed)
     Sold value     = total − closing   (includes wastage / shelf differences)
     Sales          = bill totals of orders placed this month, status delivered onward
     Gross profit   = sales − sold value ; % = gross profit ÷ sales
     Products without a purchase price aren't valued (listed).

   Section 3 – Last month (same metrics as section 2), worked backwards from today:
     last month's closing stock = this month's opening stock;
     opening = closing − purchased + wasted + delivered in that month; today's purchase prices.
     To keep the page light only data from the 1st of last month on is read.

   Section 4 – Net profit calculator (last month): net = gross profit − (transport + labour +
     rent + electricity + other); % of last month's sales. Costs are kept on this device
     (localStorage cb_costs_<YYYY-MM>), nothing is written to the database.

   Section 5 – Purchase & wastage logs for this month / last month (dropdown): every log entry
     (date, product, quantity, price per pack, total amount) with a total row; newest first.
   ========================================================= */
(() => {
  "use strict";

  const LOAD_TIMEOUT_MS = 20000;
  const DAYS = 30;
  // stock changes are logged from this date on; earlier months' opening figures are approximate
  const LOGGED_FROM = new Date(2027, 0, 1);
  const MAX_MONTHS = 2;   // this month (section 2) + last month (section 3)
  const HIDDEN = ["inactive", "hidden", "disabled"];
  const COUNTED = ["order delivered", "payment pending", "partial payment", "order completed"];
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const pretty = (p) => String(p || "").replace(/(\d{5})(\d{5})/, "$1 $2");
  const inr = (n) => (n < 0 ? "−" : "") + "₹" + Math.abs(Number(n || 0)).toLocaleString("en-IN", { maximumFractionDigits: 2, minimumFractionDigits: Math.abs(n) % 1 ? 2 : 0 });
  const pct = (n) => (n < 0 ? "−" : "") + Math.abs(n).toFixed(1) + "%";
  const round2 = (n) => Math.round(n * 100) / 100;
  const norm = (s) => String(s || "").trim().toLowerCase().replace(/\s+/g, " ");

  // Packs in an item line – same logic as the bill on the Daily Deals page (order.js)
  const UNITS = { g: ["g", 1], kg: ["g", 1000], ml: ["ml", 1], l: ["ml", 1000] };
  function amount(text) {
    const m = String(text).trim().toLowerCase().replace(/\s+/g, "").match(/^(\d+(?:\.\d+)?)(kg|g|ml|l)$/);
    return m ? { base: UNITS[m[2]][0], value: parseFloat(m[1]) * UNITS[m[2]][1] } : null;
  }
  function packSize(name) {
    const all = [...String(name).matchAll(/(\d+(?:\.\d+)?)\s*(kg|g|ml|l)(?![a-z])/gi)];
    return all.length ? amount(all[all.length - 1][1] + all[all.length - 1][2]) : null;
  }
  function packs(p, volume) {
    const v = String(volume ?? "").trim();
    if (/^\d+(\.\d+)?$/.test(v)) return parseFloat(v);
    const want = amount(v), pack = packSize(p.name);
    if (!want || !pack || want.base !== pack.base || !pack.value) return null;
    return want.value / pack.value;
  }

  /* ---------- Session: admins only ---------- */
  let user = null;
  try { user = JSON.parse(localStorage.getItem("cb_user")); } catch {}
  if (!user || !/^[6-9]\d{9}$/.test(user.phone || "")) { location.replace("index.html#home"); return; }
  if (user.role !== "admin") { location.replace(user.role === "staff" ? "orders.html" : "activity.html"); return; }
  let myName = user.name || "";
  const showName = () => { $("#menuPhone").textContent = myName || "+91 " + pretty(user.phone); };
  showName();

  const accountBtn = $("#accountBtn"), accountMenu = $("#accountMenu");
  function toggleAccount(open = accountMenu.hidden) { accountMenu.hidden = !open; accountBtn.setAttribute("aria-expanded", String(open)); }
  accountBtn.addEventListener("click", (e) => { e.stopPropagation(); toggleAccount(); });
  document.addEventListener("click", (e) => { if (!accountMenu.hidden && !e.target.closest("#account")) toggleAccount(false); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !accountMenu.hidden) toggleAccount(false); });
  $("#logoutBtn").addEventListener("click", async () => { await window.cbSignOut(); location.href = "index.html#home"; });

  /* ---------- Firestore ---------- */
  class SetupError extends Error {}
  function firestore() {
    if (!window.cbRequireStaff) return Promise.reject(new SetupError("firebase-init.js is missing."));
    return window.cbRequireStaff(user.phone).then((fb) => {
      if (!fb) { try { localStorage.removeItem("cb_user"); } catch {} location.replace("index.html#home"); return new Promise(() => {}); }
      if (!fb.staff || fb.staff.role !== "admin") { location.replace("orders.html"); return new Promise(() => {}); }
      if (fb.staff.name !== undefined && fb.staff.name !== myName) { myName = fb.staff.name || ""; showName(); }
      return fb;
    }, (e) => { throw e && e.setup ? new SetupError(e.message) : e; });
  }
  function periodStart(now = new Date()) {
    const d = new Date(now); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - (DAYS - 1));
    return d;
  }
  function monthStart(now = new Date()) { return new Date(now.getFullYear(), now.getMonth(), 1); }
  const ms = (t) => (t && typeof t.toMillis === "function" ? t.toMillis() : typeof t === "number" ? t : 0);
  async function fetchData() {
    const { db, fs } = await firestore();
    const start = periodStart(), month = monthStart();
    // only what the three sections need: from the 1st of last month (or 29 days ago, if earlier)
    const prev = new Date(month.getFullYear(), month.getMonth() - 1, 1);
    const from = new Date(Math.min(start, prev)), since = fs.Timestamp.fromDate(prev);
    const orders = fs.collection(db, "orders");
    const [ps, buy, inv, os, dl, lg] = await Promise.all([
      fs.getDocs(fs.collection(db, "products")),
      fs.getDoc(fs.doc(db, "inventory", "purchase")),
      fs.getDoc(fs.doc(db, "inventory", "stock")),
      fs.getDocs(fs.query(orders, fs.where("createdAt", ">=", fs.Timestamp.fromDate(from)))),
      fs.getDocs(fs.query(orders, fs.where("deliveredAt", ">=", since))),
      fs.getDocs(fs.query(fs.collection(db, "logs"), fs.where("at", ">=", since))),
    ]);
    // orders placed earlier but delivered since last month count for stock
    const byId = new Map();
    [...os.docs, ...dl.docs].forEach((d) => byId.set(d.id, { id: d.id, ...d.data() }));
    const all = [...byId.values()];
    return {
      start, month,
      products: ps.docs.map((d) => ({ id: d.id, ...d.data() })),
      purchase: (buy.exists() && (buy.data() || {}).price) || {},
      stock: (inv.exists() && (inv.data() || {}).stock) || {},
      orders: all.filter((o) => ms(o.createdAt) >= start.getTime()),
      allOrders: all,
      logs: lg.docs.map((d) => d.data()).filter((l) => l.type === "purchase" || l.type === "wastage"),
    };
  }

  /* ---------- Calculations ---------- */
  function averageMargin(products, purchase) {
    const shown = products.filter((p) => !HIDDEN.includes(norm(p.status || "active")) && Number(p.price) > 0);
    const counted = shown.filter((p) => typeof purchase[p.id] === "number");
    const list = counted.map((p) => ({ id: p.id, name: p.name, margin: ((Number(p.price) - purchase[p.id]) / Number(p.price)) * 100 }));
    const avg = list.length ? list.reduce((s, x) => s + x.margin, 0) / list.length : null;
    const sorted = [...list].sort((a, b) => a.margin - b.margin);
    return { avg, counted: list.length, shown: shown.length, missing: shown.length - counted.length,
             low: sorted[0] || null, high: sorted[sorted.length - 1] || null, losses: list.filter((x) => x.margin < 0).length };
  }
  function weightedMargin(orders, products, purchase) {
    const byId = new Map(products.map((p) => [p.id, p]));
    let sales = 0, cost = 0, lines = 0, skipSales = 0, skipLines = 0, orderCount = 0, left = 0;
    orders.forEach((o) => {
      if (!COUNTED.includes(norm(o.status))) { left++; return; }
      orderCount++;
      (Array.isArray(o.items) ? o.items : []).forEach((it) => {
        const sale = Number(it && it.price) || 0;
        if (!(sale > 0)) return;                                   // 0 · not available
        const p = it.sku != null ? byId.get(String(it.sku)) : null;
        const n = p ? packs(p, it.volume) : null;
        const b = p ? purchase[p.id] : undefined;
        if (!(n > 0) || typeof b !== "number") { skipSales += sale; skipLines++; return; }
        sales += sale; cost += n * b; lines++;
      });
    });
    return { margin: sales > 0 ? ((sales - cost) / sales) * 100 : null, sales: round2(sales), cost: round2(cost), profit: round2(sales - cost),
             orders: orderCount, lines, skipSales: round2(skipSales), skipLines, leftOut: left };
  }

  // value of a stock quantity (product's unit) at today's purchase price per pack
  function valueOf(p, qty, buy) {
    if (typeof buy !== "number") return null;
    const q = Number(p.quantity);
    return (q > 0 ? qty / q : qty) * buy;
  }
  // One month [from, to): closingQty = stock at the end of it (today's stock for this month)
  function monthStats({ products, purchase, closingQty, allOrders, logs, from, to }) {
    const inside = (t) => { const x = ms(t); return x >= from.getTime() && x < to.getTime(); };
    const per = new Map(products.map((p) => [p.id, { p, bought: 0, wasted: 0, sold: 0 }]));
    let purchases = 0;
    logs.filter((l) => inside(l.at)).forEach((l) => {
      const r = per.get(String(l.sku)); const q = Number(l.qty) || 0;
      if (l.type === "purchase") {
        if (r) r.bought += q;
        const amt = typeof l.amount === "number" ? l.amount
          : (Number(l.packQty) > 0 ? q / Number(l.packQty) : q) * (Number(l.purchasePrice) || 0);
        if (!r || typeof purchase[r.p.id] === "number") purchases += amt;
      } else if (l.type === "wastage" && r) r.wasted += q;
    });
    allOrders.filter((o) => inside(o.deliveredAt)).forEach((o) => {
      const d = o.stockDeducted && typeof o.stockDeducted === "object" ? o.stockDeducted : {};
      Object.keys(d).forEach((sku) => { const r = per.get(sku); if (r) r.sold += Number(d[sku]) || 0; });
    });
    let opening = 0, closing = 0, wastage = 0;
    const notValued = [], recount = [], openQty = {};
    per.forEach((r) => {
      const buy = purchase[r.p.id];
      const today = Number(closingQty[r.p.id]) || 0;
      const open = today - r.bought + r.wasted + r.sold;
      openQty[r.p.id] = open;
      if (typeof buy !== "number") { if (today || open) notValued.push(r.p.id); return; }
      if (today < 0) recount.push(r.p.id);
      opening += valueOf(r.p, Math.max(0, open), buy);
      closing += valueOf(r.p, Math.max(0, today), buy);
      wastage += valueOf(r.p, r.wasted, buy);
    });
    const sold = allOrders.filter((o) => inside(o.createdAt) && COUNTED.includes(norm(o.status)));
    const sales = sold.reduce((s, o) => s + (Number(o.billTotal) || 0), 0);
    const orderCount = sold.length;
    const total = opening + purchases, soldValue = total - closing, gp = sales - soldValue;
    return { opening: round2(opening), purchases: round2(purchases), total: round2(total), closing: round2(closing),
             soldValue: round2(soldValue), wastage: round2(wastage), sales: round2(sales), orders: orderCount,
             gp: round2(gp), gpPct: sales > 0 ? (gp / sales) * 100 : null, notValued, recount, openQty };
  }
  // This month, then last month (newest first)
  function history(data, now = new Date()) {
    const first = new Date(now.getFullYear(), now.getMonth() - (MAX_MONTHS - 1), 1);
    const rows = [];
    let closingQty = { ...data.stock };
    let from = monthStart(now), to = new Date(8.64e15);       // this month: until now
    while (from >= first && rows.length < MAX_MONTHS) {
      const m = monthStats({ ...data, closingQty, from, to });
      rows.push({ month: new Date(from), current: rows.length === 0, approx: from < LOGGED_FROM, ...m });
      closingQty = m.openQty;
      to = from; from = new Date(from.getFullYear(), from.getMonth() - 1, 1);
    }
    return { rows, more: from >= first };
  }

  /* ---------- Render ---------- */
  const state = $("#state"), cards = $("#rpCards");
  function showState(kind, text = "") {
    const S = { loading: ["", "Calculating…", ""], error: ["⚠️", "Couldn't load the report", text || "Please check your internet connection and try again."] }[kind];
    cards.hidden = true; state.hidden = false;
    $("#stateSpin").hidden = kind !== "loading";
    $("#stateIco").hidden = kind === "loading"; $("#stateIco").textContent = S[0];
    $("#stateTitle").textContent = S[1]; $("#stateText").textContent = S[2];
    $("#retryBtn").hidden = kind !== "error";
  }
  const fact = (k, v, cls = "") => `<div${cls ? ` class="${cls}"` : ""}><dt>${esc(k)}</dt><dd>${v}</dd></div>`;
  const tone = (m) => (m == null ? "" : m < 0 ? "is-loss" : m < 10 ? "is-low" : "is-good");
  const dmy = (d) => d.toLocaleDateString("en-IN", { day: "numeric", month: "short" });

  function render(data) {
    const a = averageMargin(data.products, data.purchase);
    const w = weightedMargin(data.orders, data.products, data.purchase);

    $("#avgValue").textContent = a.avg == null ? "–" : pct(a.avg);
    $("#cardAvg").className = "rp-card " + tone(a.avg);
    $("#avgSub").textContent = a.avg == null ? "No shown product has a purchase price yet." : `across ${a.counted} product${a.counted === 1 ? "" : "s"}`;
    $("#avgFacts").innerHTML = (a.low ? fact("Lowest", `${esc(a.low.id)} · ${pct(a.low.margin)}`, a.low.margin < 0 ? "is-loss" : "") : "")
      + (a.high ? fact("Highest", `${esc(a.high.id)} · ${pct(a.high.margin)}`) : "")
      + (a.losses ? fact("Selling below cost", `${a.losses} product${a.losses === 1 ? "" : "s"}`, "is-loss") : "")
      + (a.missing ? fact("Not counted", `${a.missing} without a purchase price`, "is-warn") : "");

    const today = new Date();
    $("#wValue").textContent = w.margin == null ? "–" : pct(w.margin);
    $("#cardWeighted").className = "rp-card " + tone(w.margin);
    $("#wSub").textContent = w.margin == null
      ? `No counted sales between ${dmy(data.start)} and ${dmy(today)}.`
      : `${dmy(data.start)} – ${dmy(today)} · ${w.orders} order${w.orders === 1 ? "" : "s"}`;
    $("#wFacts").innerHTML = fact("Sales", inr(w.sales)) + fact("Cost", inr(w.cost))
      + fact("Gross profit", inr(w.profit), w.profit < 0 ? "is-loss" : "is-profit")
      + (w.skipLines ? fact("Not counted", `${inr(w.skipSales)} · ${w.skipLines} line${w.skipLines === 1 ? "" : "s"} (no purchase price / pack size)`, "is-warn") : "")
      + (w.leftOut ? fact("Not yet delivered", `${w.leftOut} order${w.leftOut === 1 ? "" : "s"} left out`) : "");

    state.hidden = true; cards.hidden = false;
    renderMonth(data);
    setupLogs(data);
  }
  function renderMonth(data) {
    const h = history(data);
    renderHistory(h);
    const m = h.rows[0], now = new Date(), first = data.month;
    const d = (x) => x.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
    $("#mTitle").textContent = first.toLocaleDateString("en-IN", { month: "long", year: "numeric" });
    const row = (label, sub, value, cls = "") => `<div class="${cls}"><dt>${esc(label)}<small>${esc(sub)}</small></dt><dd>${value}</dd></div>`;
    $("#mStats").innerHTML =
        row("Opening inventory value", `as on ${d(first)}`, inr(m.opening))
      + row("Purchases this month", `${d(first)} – ${d(now)}`, "+ " + inr(m.purchases))
      + row("Total inventory value", "opening + purchases", inr(m.total), "is-sum")
      + row("Closing inventory value", `as on ${d(now)}`, "− " + inr(m.closing))
      + row("Inventory sold value", m.wastage ? `total − closing · incl. wastage ${inr(m.wastage)}` : "total − closing", inr(m.soldValue), "is-sum")
      + row("Total sales this month", `${m.orders} order${m.orders === 1 ? "" : "s"} placed this month`, inr(m.sales));
    const tone = m.gpPct == null ? "" : m.gp < 0 ? "is-loss" : m.gpPct < 10 ? "is-low" : "is-good";
    $("#mGp").className = "rp-gp " + tone;
    $("#mGp").innerHTML = `<div><span>Gross profit</span><b>${inr(m.gp)}</b></div><div><span>Gross profit %</span><b>${m.gpPct == null ? "–" : pct(m.gpPct)}</b></div>`;
    const notes = [];
    if (first < LOGGED_FROM) notes.push(`Approximate this month: stock was entered by hand before stock logging started. Figures are exact from ${LOGGED_FROM.toLocaleDateString("en-IN", { month: "long", year: "numeric" })}.`);
    if (m.notValued.length) notes.push(`Not valued (no purchase price): ${m.notValued.join(", ")}`);
    if (m.recount.length) notes.push(`Below zero – recount and use － Remove / ＋ Add: ${m.recount.join(", ")}`);
    $("#mNotes").innerHTML = notes.map((n) => `<li>${esc(n)}</li>`).join("");
    $("#mNotes").hidden = !notes.length;
    $("#rpMonth").hidden = false;
  }
  /* ---------- Net profit calculator ---------- */
  const COST_IDS = ["cTransport", "cLabour", "cRent", "cPower", "cOther"];
  let netBase = null;   // last month's row
  const costKey = (d) => `cb_costs_${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  function readCost(v) {
    const t = String(v ?? "").replace(/[₹,\s]/g, "");
    if (!t) return 0;
    return /^\d+(\.\d+)?$/.test(t) ? Number(t) : null;
  }
  function calcNet() {
    if (!netBase) return;
    let total = 0; const bad = [];
    COST_IDS.forEach((id) => {
      const el = $("#" + id), v = readCost(el.value);
      el.classList.toggle("bad", v === null);
      if (v === null) bad.push(el.closest("label").querySelector("span").textContent.replace(" (₹)", "")); else total += v;
    });
    $("#nErr").textContent = bad.length ? `Enter a number for: ${bad.join(", ")}` : "";
    total = round2(total);
    const net = round2(netBase.gp - total);
    $("#nCosts").textContent = (total ? "− " : "") + inr(total);
    $("#nNet").textContent = inr(net);
    $("#nPct").textContent = netBase.sales > 0 ? pct((net / netBase.sales) * 100) : "–";
    $("#nResult").className = "rp-gp " + (net < 0 ? "is-loss" : netBase.sales > 0 && (net / netBase.sales) * 100 < 5 ? "is-low" : "is-good");
    if (!bad.length) {
      const saved = Object.fromEntries(COST_IDS.map((id) => [id, $("#" + id).value.trim()]).filter(([, v]) => v));
      try { if (Object.keys(saved).length) localStorage.setItem(costKey(netBase.month), JSON.stringify(saved)); else localStorage.removeItem(costKey(netBase.month)); } catch {}
    }
  }
  function renderNet(row) {
    netBase = row;
    $("#nMonth").textContent = row.month.toLocaleDateString("en-IN", { month: "long", year: "numeric" });
    $("#nGross").textContent = inr(row.gp);
    $("#nGross").className = row.gp < 0 ? "is-loss" : "";
    $("#nSales").textContent = `sales ${inr(row.sales)} − sold value ${inr(row.soldValue)}${row.approx ? " · approx." : ""}`;
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(costKey(row.month))) || {}; } catch {}
    COST_IDS.forEach((id) => { $("#" + id).value = saved[id] || ""; });
    calcNet();
    $("#rpNet").hidden = false;
  }
  $("#nForm").addEventListener("input", calcNet);
  $("#nForm").addEventListener("submit", (e) => e.preventDefault());
  $("#nClear").addEventListener("click", () => { COST_IDS.forEach((id) => { $("#" + id).value = ""; }); calcNet(); $("#cTransport").focus(); });

  /* ---------- Purchase & wastage logs ---------- */
  let logData = null;
  const numFmt = (n) => Number(n).toLocaleString("en-IN", { maximumFractionDigits: 3 });
  function logRows(logs, type, from, to) {
    return logs.filter((l) => l.type === type && ms(l.at) >= from.getTime() && ms(l.at) < to.getTime())
      .sort((a, b) => ms(b.at) - ms(a.at))
      .map((l) => {
        const q = Number(l.qty) || 0, pq = Number(l.packQty) > 0 ? Number(l.packQty) : null;
        const packsN = pq ? q / pq : null;
        const amount = typeof l.amount === "number" ? l.amount : null;
        const per = type === "purchase" ? (typeof l.purchasePrice === "number" ? l.purchasePrice : null)
          : (amount != null && packsN ? round2(amount / packsN) : null);
        return { at: ms(l.at), name: l.productName || l.sku, sku: l.sku, qty: q, unit: l.unit || "", packs: packsN, per, amount, reason: l.reason || "", note: l.note || "", by: l.byName || "" };
      });
  }
  function renderLogs() {
    if (!logData) return;
    const off = Number($("#lMonth").value) || 0;
    const now = new Date();
    const from = new Date(now.getFullYear(), now.getMonth() - off, 1), to = off ? new Date(now.getFullYear(), now.getMonth() - off + 1, 1) : new Date(8.64e15);
    const when = (t) => { const x = new Date(t); return x.toLocaleDateString("en-IN", { day: "numeric", month: "short" }) + `<small>${x.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })}</small>`; };
    const qtyCell = (r) => `${esc(numFmt(r.qty))} ${esc(r.unit)}${r.packs != null ? `<small>${esc(numFmt(round2(r.packs)))} pack${r.packs === 1 ? "" : "s"}</small>` : ""}`;
    const prod = (r) => `<td class="l-prod">${esc(r.name)}<small>${esc(r.sku)}${r.note ? " · " + esc(r.note) : ""}${r.by ? " · " + esc(r.by) : ""}</small></td>`;
    const money = (n) => (n == null ? "–" : inr(n));
    const month = from.toLocaleDateString("en-IN", { month: "long", year: "numeric" });
    const draw = (type, body, foot, count, cols) => {
      const rows = logRows(logData, type, from, to);
      const sum = round2(rows.reduce((s, r) => s + (r.amount || 0), 0));
      $(count).textContent = rows.length ? `· ${rows.length} entr${rows.length === 1 ? "y" : "ies"}` : "";
      $(body).innerHTML = rows.length ? rows.map((r) => `<tr><th scope="row">${when(r.at)}</th>${prod(r)}<td>${qtyCell(r)}</td>${type === "wastage" ? `<td class="l-reason">${esc(r.reason)}</td>` : ""}<td>${money(r.per)}</td><td>${money(r.amount)}</td></tr>`).join("")
        : `<tr><td class="l-empty" colspan="${cols}">No ${type === "purchase" ? "purchases" : "wastage"} in ${esc(month)}.</td></tr>`;
      $(foot).innerHTML = rows.length ? `<tr><th scope="row" colspan="${cols - 1}">Total · ${esc(month)}</th><td>${inr(sum)}</td></tr>` : "";
    };
    draw("purchase", "#lInBody", "#lInFoot", "#lInCount", 5);
    draw("wastage", "#lOutBody", "#lOutFoot", "#lOutCount", 6);
  }
  function setupLogs(data) {
    logData = data.logs;
    const now = new Date(), sel = $("#lMonth"), keep = sel.value || "0";
    sel.innerHTML = [0, 1].map((off) => `<option value="${off}">${off ? "Last month" : "This month"} · ${new Date(now.getFullYear(), now.getMonth() - off, 1).toLocaleDateString("en-IN", { month: "short", year: "numeric" })}</option>`).join("");
    sel.value = keep;
    renderLogs();
    $("#rpLogs").hidden = false;
  }
  $("#lMonth").addEventListener("change", renderLogs);

  function renderHistory(h) {
    const cell = (v, cls = "") => `<td class="${cls}">${v}</td>`;
    $("#hBody").innerHTML = h.rows.filter((r) => !r.current).map((r) => {
      const gpCls = r.gp < 0 ? "is-loss" : "is-profit";
      return `<tr class="${r.current ? "is-current" : ""}">
        <th scope="row">${esc(r.month.toLocaleDateString("en-IN", { month: "short", year: "numeric" }))}${r.current ? `<small>so far</small>` : ""}${r.approx ? `<small class="h-approx" title="Stock entered by hand before stock logging started">approx.</small>` : ""}</th>
        ${cell(inr(r.opening))}${cell(inr(r.purchases))}${cell(inr(r.total))}${cell(inr(r.closing))}
        ${cell(inr(r.soldValue) + (r.wastage ? `<small>wastage ${inr(r.wastage)}</small>` : ""))}
        ${cell(inr(r.sales) + `<small>${r.orders} order${r.orders === 1 ? "" : "s"}</small>`)}
        ${cell(inr(r.gp), gpCls)}${cell(r.gpPct == null ? "–" : pct(r.gpPct), gpCls)}
      </tr>`;
    }).join("");
    $("#hNote").textContent = "";
    $("#rpHistory").hidden = false;
    const last = h.rows.find((r) => !r.current);
    if (last) renderNet(last);
  }

  /* ---------- Load ---------- */
  let loading = false;
  async function load() {
    if (loading) return;
    loading = true; showState("loading");
    let timer;
    try {
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Timed out loading the report")), LOAD_TIMEOUT_MS); });
      render(await Promise.race([fetchData(), timeout]));
    } catch (err) {
      console.error("[C-Bazaar] Could not load report:", err);
      showState("error", err instanceof SetupError ? err.message
        : err && err.code === "permission-denied" ? "Not allowed. Please make sure the latest database rules are published." : "");
    } finally { clearTimeout(timer); loading = false; }
  }
  $("#retryBtn").addEventListener("click", load);
  // for tests
  window.__cbReport = { averageMargin, weightedMargin, packs, periodStart, monthStart, monthStats, valueOf, history };
  load();
})();
