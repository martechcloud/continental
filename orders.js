/* =========================================================
   C-Bazaar – Staff: partner orders
   For numbers in the "admins" collection (admin / staff).
   STAFF
   - "Order placed": every order still waiting, all partners
   - "Delivered": orders delivered today and yesterday
   ADMIN
   - every order of every partner, any status: tabs Order placed / Delivered /
     Payment pending / Partial payment / Completed / All
   - can edit items at any status and set any of the 5 statuses
     (partial payment: amount paid so far → partner sees what's pending;
      completed: how the payment was collected – cash or online)
   Staff can:
   - change an order only from "order placed" to "order delivered"
   - while "order placed": change quantities with the product's volume tags
     (or "0 · Not available") and add items; items already in the bill can't be removed.
     The customer's original items + total are kept (originalItems / originalBillTotal).
   The database rules allow nothing else.
   ========================================================= */
(() => {
  "use strict";

  const ORDERS = "orders";
  const PLACED = "order placed", DELIVERED = "order delivered", PENDING = "payment pending", PARTIAL = "partial payment", COMPLETED = "order completed";
  const STATUSES = [PLACED, DELIVERED, PENDING, PARTIAL, COMPLETED];   // the order admins can set
  const STATUS_LABEL = { [PLACED]: "Order placed", [DELIVERED]: "Order delivered", [PENDING]: "Payment pending", [PARTIAL]: "Partial payment", [COMPLETED]: "Order completed" };
  const STATUS_CLASS = { [PLACED]: "s-placed", [DELIVERED]: "s-done", [PENDING]: "s-pending", [PARTIAL]: "s-partial", [COMPLETED]: "s-complete" };
  const MODES = { cash: "Cash", online: "Online" };
  const MAX_ADMIN = 1000;       // admin: latest orders loaded
  const LOAD_TIMEOUT_MS = 15000;
  const MAX_ORDERS = 500;
  const ITEMS_PREVIEW = 3;
  const CONFIRM_MS = 4000;      // "Tap again to confirm" window
  const TRACK_URL = "https://martechcloud.github.io/continental/activity.html";

  const $ = (s, el = document) => el.querySelector(s);
  const inr = (n) => {
    const v = Math.round(Number(n) * 100) / 100, whole = Number.isInteger(v);
    return "₹" + v.toLocaleString("en-IN", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 });
  };
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const norm = (s) => String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  const pretty = (p) => String(p || "").replace(/(\d{5})(\d{5})/, "$1 $2");
  const dateText = (ms) => new Date(ms).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  const qtyText = (v) => (/^\d+$/.test(String(v ?? "").trim()) ? "Qty " + v : String(v ?? ""));
  const msOf = (t) => (t && typeof t.toMillis === "function" ? t.toMillis() : 0);

  /* ---------- Session (hint; the real check is cbRequireStaff) ---------- */
  let user = null;
  try { user = JSON.parse(localStorage.getItem("cb_user")); } catch {}
  if (!user || !/^[6-9]\d{9}$/.test(user.phone || "")) { location.replace("index.html#home"); return; }
  if (user.role !== "admin" && user.role !== "staff") { location.replace("activity.html"); return; } // partners: their own page
  const ADMIN = user.role === "admin";   // page view only – the rules check the role again
  const ROLE = ADMIN ? "Admin" : "Staff";
  let myName = user.name || "";   // staff member's name (admins/{number}.name)
  const nameOr = (name, phone) => name || (phone ? "+91 " + pretty(phone) : "");
  function showName() {
    $("#menuPhone").textContent = nameOr(myName, user.phone);
    $("#accountBtn").setAttribute("aria-label", "Account, " + nameOr(myName, user.phone));
  }
  // Admin: "Partners", "Users", "Inventory Master", "Reports" and "Settings" pages in the account menu
  function addPartnersLink() {
    const menu = document.getElementById("accountMenu");
    if (!menu || menu.querySelector('a[href="partners.html"]')) return;
    const a = document.createElement("a");
    a.className = "am-link"; a.href = "partners.html";
    a.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.2"/><path d="M3.5 19.5c0-3.2 2.5-5.3 5.5-5.3s5.5 2.1 5.5 5.3M15.5 5.2a3 3 0 0 1 0 5.6M17.5 14.6c1.8.6 3 2.4 3 4.9"/></svg> Partners ';
    const links = menu.querySelectorAll(".am-link");
    const after = links[0];
    if (after) after.after(a); else menu.querySelector(".am-logout").before(a);
    const u = document.createElement("a");
    u.className = "am-link"; u.href = "users.html";
    u.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="7.5" r="3.5"/><path d="M5 20.5c0-4 3.1-6.5 7-6.5s7 2.5 7 6.5M18.5 4.5l1 1 2-2"/></svg> Users ';
    a.after(u);
    const inv = document.createElement("a");
    inv.className = "am-link"; inv.href = "inventory.html";
    inv.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 7.5 12 3l8.5 4.5v9L12 21l-8.5-4.5z"/><path d="M3.5 7.5 12 12l8.5-4.5M12 12v9"/></svg> Inventory Master ';
    u.after(inv);
    const rp = document.createElement("a");
    rp.className = "am-link"; rp.href = "reports.html";
    rp.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20.5h16M6.5 17V11M11 17V6.5M15.5 17v-4M20 17V8.5"/></svg> Reports ';
    inv.after(rp);
    const st = document.createElement("a");
    st.className = "am-link"; st.href = "settings.html";
    st.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M12 2.8v2.4M12 18.8v2.4M4.2 7.5l2.1 1.2M17.7 15.3l2.1 1.2M4.2 16.5l2.1-1.2M17.7 8.7l2.1-1.2"/></svg> Settings ';
    rp.after(st);
  }
  if (ADMIN) addPartnersLink();
  $("#menuRole").textContent = ROLE.toLowerCase();
  $("#staffTag").textContent = ROLE;
  showName();
  $("#year").textContent = new Date().getFullYear();

  /* ---------- Account menu ---------- */
  const accountBtn = $("#accountBtn"), accountMenu = $("#accountMenu");
  function toggleAccount(open = accountMenu.hidden) { accountMenu.hidden = !open; accountBtn.setAttribute("aria-expanded", String(open)); }
  accountBtn.addEventListener("click", (e) => { e.stopPropagation(); toggleAccount(); });
  document.addEventListener("click", (e) => { if (!accountMenu.hidden && !e.target.closest("#account")) toggleAccount(false); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !accountMenu.hidden) { toggleAccount(false); accountBtn.focus(); } });
  $("#logoutBtn").addEventListener("click", async () => { await window.cbSignOut(); location.href = "index.html#home"; });

  /* ---------- Toast ---------- */
  const toastEl = $("#toast"); let toastT;
  function toast(text, action, warn) {
    toastEl.textContent = text;
    toastEl.classList.toggle("warn", !!warn);
    if (warn) { const w = document.createElement("span"); w.className = "toast-warn"; w.textContent = warn; toastEl.append(w); }
    toastEl.classList.toggle("has-action", !!action);
    if (action) {
      const a = document.createElement("a");
      a.className = "toast-act"; a.href = action.href;
      if (/^https:/.test(action.href)) { a.target = "_blank"; a.rel = "noopener"; }   // app links open the app directly
      a.textContent = action.label;
      a.addEventListener("click", () => setTimeout(() => toastEl.classList.remove("show"), 300));
      toastEl.append(" ", a);
    }
    toastEl.classList.add("show"); clearTimeout(toastT);
    toastT = setTimeout(() => toastEl.classList.remove("show"), action || warn ? 9000 : 2600);
  }

  /* ---------- Firestore ---------- */
  class SetupError extends Error {}
  function leave() { try { localStorage.removeItem("cb_user"); } catch {} location.replace("index.html#home"); return new Promise(() => {}); }
  function firestore() {
    if (!window.cbRequireStaff) return Promise.reject(new SetupError("firebase-init.js is missing."));
    return window.cbRequireStaff(user.phone).then((fb) => {
      if (fb && fb.staff) { myName = fb.staff.name || ""; showName(); }
      return fb || leave();
    }, (e) => { throw e && e.setup ? new SetupError(e.message) : e; });
  }
  // Start of yesterday (this device's time) – "Delivered" shows today + yesterday
  function startOfYesterday() { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - 1); return d; }

  let partners = new Map();   // partner ID → { tradeName, name, phones }
  /* LIVE: the order lists stay connected to Firestore; any change (new order, status,
     items, payment – by anyone) shows here by itself.
     Admin: every order, newest first. Staff: all "order placed" + delivered since yesterday. */
  let unsubs = [], watchDay = 0;
  function stopWatching() { unsubs.forEach((u) => { try { u(); } catch {} }); unsubs = []; }
  // Resolves with the first data; later changes go to onData(data) (or onData(null, err))
  function watchAll(onData) {
    return new Promise((resolve, reject) => {
      let first = true;
      const deliver = (d) => { if (first) { first = false; resolve(d); } else onData(d); };
      const fail = (err) => { stopWatching(); if (first) { first = false; reject(err); } else onData(null, err); };
      (async () => {
        const { db, fs } = await firestore();
        const col = fs.collection(db, ORDERS);
        setPartners(await fs.getDocs(fs.collection(db, "partners")));
        stopWatching();
        if (ADMIN) {   // every order, newest first (single-field order: no extra index needed)
          unsubs.push(fs.onSnapshot(fs.query(col, fs.orderBy("createdAt", "desc"), fs.limit(MAX_ADMIN)), (snap) => {
            deliver({ ...group(snap.docs.map(row).sort((a, b) => b.at - a.at)), capped: snap.docs.length >= MAX_ADMIN });
          }, fail));
          return;
        }
        let placed = null, delivered = null;
        const both = () => { if (placed && delivered) deliver({ placed, delivered }); };
        watchDay = startOfYesterday().getTime();
        unsubs.push(fs.onSnapshot(fs.query(col, fs.where("status", "==", PLACED), fs.limit(MAX_ORDERS)), (snap) => {
          placed = snap.docs.map(row).sort((a, b) => b.at - a.at); both();
        }, fail));
        // one field only (no extra Firestore index needed); status is checked here
        unsubs.push(fs.onSnapshot(fs.query(col, fs.where("deliveredAt", ">=", fs.Timestamp.fromDate(startOfYesterday())), fs.limit(MAX_ORDERS)), (snap) => {
          delivered = snap.docs.map(row).filter((r) => norm(r.status) === DELIVERED).sort((a, b) => b.deliveredAt - a.deliveredAt); both();
        }, fail));
      })().catch(fail);
    });
  }
  function setPartners(snap) {
    partners = new Map(snap.docs.map((d) => { const x = d.data(); return [d.id, { tradeName: x.tradeName || "", name: x.name || "", phones: Array.isArray(x.phones) ? x.phones.map(String) : [] }]; }));
  }
  function row(doc) {
      const d = doc.data({ serverTimestamps: "estimate" });
      return {
        id: doc.id, partnerId: d.partnerId || "", partnerPhone: d.partnerPhone || "",
        at: msOf(d.createdAt), deliveredAt: msOf(d.deliveredAt), deliveredBy: d.deliveredBy || "", deliveredByName: d.deliveredByName || "",
        placedBy: d.placedBy || "", placedByName: d.placedByName || "",
        items: Array.isArray(d.items) ? d.items : [], billTotal: typeof d.billTotal === "number" ? d.billTotal : null,
        status: d.status, source: d.source || "",
        originalItems: Array.isArray(d.originalItems) ? d.originalItems : null,
        originalBillTotal: typeof d.originalBillTotal === "number" ? d.originalBillTotal : null,
        stockDeducted: d.stockDeducted && typeof d.stockDeducted === "object" ? d.stockDeducted : null,
        stockSkipped: Array.isArray(d.stockSkipped) ? d.stockSkipped.map(String) : [],
        editedBy: d.editedBy || "", editedByName: d.editedByName || "", editedAt: msOf(d.editedAt),
        statusBy: d.statusBy || "", statusByName: d.statusByName || "", statusAt: msOf(d.statusAt),
        paidAmount: typeof d.paidAmount === "number" ? d.paidAmount : null, paymentMode: d.paymentMode || "",
      };
  }
  // Admin: split all orders into the status tabs
  function group(all) {
    const out = { all };
    TABS.forEach((t) => { if (t.status) out[t.key] = all.filter((r) => norm(r.status) === t.status); });
    out.delivered.sort((a, b) => (b.deliveredAt || b.at) - (a.deliveredAt || a.at));
    return out;
  }
  /* ---------- Admin filters: trade name, customer name, order date range ---------- */
  const F = { trade: "", cust: "", from: "", to: "" };
  const fEl = { box: $("#ordFilters"), trade: $("#fTrade"), cust: $("#fCust"), from: $("#fFrom"), to: $("#fTo"), clear: $("#fClear") };
  const filtersOn = () => ADMIN && !!(F.trade || F.cust || F.from || F.to);
  const dayStart = (d) => new Date(d + "T00:00:00").getTime();
  const dayEnd = (d) => new Date(d + "T23:59:59.999").getTime();
  function passes(r) {
    if (!filtersOn()) return true;
    const p = partnerOf(r);
    if (F.trade && norm(p.tradeName) !== F.trade) return false;
    if (F.cust && norm(p.name) !== F.cust) return false;
    if (F.from && r.at < dayStart(F.from)) return false;
    if (F.to && r.at > dayEnd(F.to)) return false;
    return true;
  }
  const view = (key) => (data[key] || []).filter(passes);
  // Dropdown choices from the partner list (keeps the current choice if it's still there)
  function fillFilters() {
    const uniq = (key) => {
      const m = new Map();
      partners.forEach((p) => { const t = String(p[key] || "").trim(); if (t) m.set(norm(t), t); });
      return [...m].sort((a, b) => a[1].localeCompare(b[1]));
    };
    const fill = (sel, label, list) => {
      const cur = sel.value;
      sel.innerHTML = `<option value="">${label}</option>` + list.map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join("");
      sel.value = list.some(([v]) => v === cur) ? cur : "";
    };
    fill(fEl.trade, "All trade names", uniq("tradeName"));
    fill(fEl.cust, "All customers", uniq("name"));
    readFilters();
    fEl.box.hidden = false;
  }
  function readFilters() {
    if (fEl.from.value && fEl.to.value && fEl.from.value > fEl.to.value) [fEl.from.value, fEl.to.value] = [fEl.to.value, fEl.from.value]; // dates the wrong way round
    Object.assign(F, { trade: fEl.trade.value, cust: fEl.cust.value, from: fEl.from.value, to: fEl.to.value });
    fEl.to.min = F.from; fEl.from.max = F.to;
    fEl.clear.disabled = !filtersOn();
    fEl.box.classList.toggle("is-on", filtersOn());
    [fEl.trade, fEl.cust, fEl.from, fEl.to].forEach((e) => e.classList.toggle("set", !!e.value));
  }
  if (ADMIN) {
    if (window.cbSelect) [fEl.trade, fEl.cust].forEach((e) => window.cbSelect(e));   // themed lists (cb-select.js)
    [fEl.trade, fEl.cust, fEl.from, fEl.to].forEach((e) => e.addEventListener("change", () => { readFilters(); disarm(); render(); }));
    fEl.clear.addEventListener("click", () => {
      fEl.trade.value = fEl.cust.value = fEl.from.value = fEl.to.value = "";
      readFilters(); render(); toast("Filters cleared");
    });
  }

  /* ---------- Admin: payment pending summary ----------
     With a trade name / customer name filter (dates optional): the filtered orders that
     are "payment pending" (whole bill due) or "partial payment" (bill − paid), per partner,
     with a button to send that partner the list on WhatsApp. */
  const dueOf = (r) => {
    const k = norm(r.status);
    if (r.billTotal == null) return 0;
    if (k === PENDING) return r.billTotal;
    if (k === PARTIAL) return Math.max(0, round2(r.billTotal - (r.paidAmount || 0)));
    return 0;
  };
  const shortDay = (s) => new Date(s + "T00:00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
  // ONE summary for everything the filter shows: payment pending + partial payment together
  function pendingGroups() {
    if (!ADMIN || !(F.trade || F.cust)) return [];
    const rows = [];
    for (const r of view("all")) { const due = dueOf(r); if (due) rows.push({ r, due }); }
    if (!rows.length) return [];
    rows.sort((a, b) => a.r.at - b.r.at);
    // shop name(s) and the customer name, from the partner records of these orders
    const shops = new Map(), people = new Map();
    rows.forEach(({ r }) => {
      const p = partnerOf(r);
      if (p.tradeName) shops.set(norm(p.tradeName), p.tradeName);
      if (p.name) people.set(norm(p.name), p.name);
    });
    // send to the number of the latest unpaid order's partner (first saved number), else that order's number
    const latest = rows[rows.length - 1].r, lp = partnerOf(latest);
    const phone = (lp.phones || []).find((x) => /^[6-9]\d{9}$/.test(x)) || latest.partnerPhone;
    const name = [...shops.values()].join(" / ") || [...people.values()].join(" / ") || "+91 " + pretty(latest.partnerPhone);
    return [{ key: "all", name, customer: [...people.values()].join(" / "), phone, rows, total: round2(rows.reduce((t, x) => t + x.due, 0)) }];
  }
  function summaryMessage(g) {
    const period = F.from || F.to ? `Orders: ${F.from ? shortDay(F.from) : "start"} to ${F.to ? shortDay(F.to) : "today"}` : "";
    return [
      "*C-Bazaar – Payment pending*",
      `Partner: ${g.name}`,
      ...(g.customer && g.customer !== g.name ? [`Customer: ${g.customer}`] : []),
      `Date: ${new Date().toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}`,
      ...(period ? [period] : []),
      "",
      ...g.rows.map((x, i) => `${i + 1}. ${x.r.id} – ${inr(x.due)}${norm(x.r.status) === PARTIAL ? " (part paid)" : ""}`),
      "",
      `*Total pending: ${inr(g.total)}*`,
      "",
      `You can check the details here: ${TRACK_URL.replace(/^https:\/\//, "")}`,
    ].join("\n");
  }
  function renderPaySummary() {
    const box = $("#paySum");
    const groups = pendingGroups();
    box.hidden = !groups.length;
    if (!groups.length) { box.innerHTML = ""; return; }
    box.innerHTML = groups.map((g) => {
      const url = /^[6-9]\d{9}$/.test(g.phone || "") ? businessLink("91" + g.phone, summaryMessage(g)) : "";
      return `
      <div class="ps-card">
        <div class="ps-head">
          <p class="ps-title"><b>${esc(g.name)}</b> · ${g.rows.length} order${g.rows.length === 1 ? "" : "s"} with payment pending</p>
          <p class="ps-total">Total pending <b>${esc(inr(g.total))}</b></p>
        </div>
        <ul class="ps-list">${g.rows.map((x) => `<li><span class="ps-id">${esc(x.r.id)}</span>${statusPill(x.r.status)}<b>${esc(inr(x.due))}</b></li>`).join("")}</ul>
        ${url ? `<a class="wa-btn s-pending ps-send" href="${esc(url)}"${isWebLink(url) ? ` target="_blank" rel="noopener"` : ""}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a9 9 0 0 0-7.8 13.5L3 21l4.6-1.2A9 9 0 1 0 12 3Zm5.2 12.6c-.2.6-1.3 1.2-1.8 1.2-.5.1-1 .2-3.4-.7a11.8 11.8 0 0 1-4.6-4c-.3-.5-1.1-1.6-1.1-3s.7-2.1 1-2.4c.3-.3.6-.3.8-.3h.6c.2 0 .4 0 .6.5l.9 2.1c.1.2.1.4 0 .6l-.4.6-.4.5c-.1.2-.3.3-.1.6.2.3.8 1.4 1.8 2.2 1.2 1.1 2.3 1.4 2.6 1.6.3.1.5.1.7-.1l1-1.2c.2-.3.4-.2.7-.1l2 1c.3.1.5.2.5.3.1.1.1.6-.1 1.1Z"/></svg>
            Send payment pending summary</a>` : `<p class="ps-nophone">No phone number saved for this partner.</p>`}
      </div>`;
    }).join("");
  }

  const findRow = (id) => (ADMIN ? data.all || [] : [...(data.placed || []), ...(data.delivered || [])]).find((r) => r.id === id);

  // Who the order is for (by partner ID; older orders by number)
  function partnerOf(r) {
    let p = r.partnerId && partners.get(r.partnerId);
    if (!p && r.partnerPhone) p = [...partners.values()].find((x) => x.phones.includes(r.partnerPhone));
    return p || { tradeName: "", name: "", phones: [] };
  }

  /* ---------- Page state ---------- */
  const state = $("#state"), card = $("#actCard"), tools = $("#actTools"), rowsEl = $("#actRows");
  let data = {}, tab = "placed";

  const TABS = ADMIN
    ? [
        { key: "placed", label: "Order placed", short: "Placed", status: PLACED, none: ["🎉", "No orders waiting", "Every order has been delivered."] },
        { key: "delivered", label: "Delivered", status: DELIVERED, none: ["🚚", "No delivered orders", "Orders marked delivered show here."] },
        { key: "pending", label: "Payment pending", short: "Unpaid", status: PENDING, none: ["💰", "No payment pending", "Orders waiting for payment show here."] },
        { key: "partial", label: "Partial payment", short: "Part paid", status: PARTIAL, none: ["🧾", "No partial payments", "Orders paid in part show here."] },
        { key: "completed", label: "Completed", status: COMPLETED, none: ["✅", "No completed orders", "Completed orders show here."] },
        { key: "all", label: "All", none: ["📦", "No orders yet", "Orders of all partners show here."] },
      ]
    : [
        { key: "placed", label: "Order placed", status: PLACED, none: ["🎉", "No orders waiting", "Every order has been delivered."] },
        { key: "delivered", label: "Delivered", small: "today & yesterday", status: DELIVERED, none: ["🚚", "Nothing delivered yet", "Orders marked delivered today or yesterday show here."] },
      ];
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const tabsEl = $(".ord-tabs");
  tabsEl.innerHTML = TABS.map((t, i) => `<button type="button" role="tab" class="ord-tab" id="tab${cap(t.key)}" data-tab="${t.key}" aria-selected="${i === 0}" aria-controls="actCard">${t.short ? `<span class="t-full">${esc(t.label)}</span><span class="t-short" aria-hidden="true">${esc(t.short)}</span>` : esc(t.label)}${t.small ? ` <small>${esc(t.small)}</small>` : ""} <b id="count${cap(t.key)}">–</b></button>`).join("");
  tabsEl.addEventListener("click", (e) => { const b = e.target.closest("[data-tab]"); if (b) setTab(b.dataset.tab); });

  function showState(kind, text = "") {
    const S = {
      loading: ["", "Loading orders…", ""],
      none: (TABS.find((t) => t.key === tab) || TABS[0]).none,
      filtered: ["🔍", "No orders match these filters", "Try another trade name, customer or dates, or tap Clear."],
      error: ["⚠️", "Couldn't load orders", text || "Please check your internet connection and try again."],
    }[kind];
    card.hidden = true;
    state.hidden = false;
    tools.hidden = kind === "loading" || kind === "error";
    $("#stateSpin").hidden = kind !== "loading";
    $("#stateIco").hidden = kind === "loading";
    $("#stateIco").textContent = S[0];
    $("#stateTitle").textContent = S[1];
    $("#stateText").textContent = S[2];
    $("#retryBtn").hidden = kind !== "error";
  }

  // "Qty 5 (ordered Qty 10)", "Not available", "added by C-Bazaar"
  function itemLi(it, orig, added) {
    const zero = multiplier(it && it.name, it && it.volume) === 0;
    const changed = orig && orig.volume !== it.volume;
    const qty = zero ? `<span class="a-na">Not available</span>` : `<span class="a-qty">${esc(qtyText(it && it.volume))}</span>`;
    return `<li><span class="a-name">${esc(it && it.name)}</span> ${qty}`
      + (changed ? ` <span class="a-was">(ordered ${esc(qtyText(orig.volume))})</span>` : "")
      + (added ? ` <span class="a-was">(added)</span>` : "") + `</li>`;
  }
  const itemsHtml = (r) => {
    const orig = r.originalItems;
    const li = (it, i) => itemLi(it, orig && orig[i], !!orig && i >= orig.length);
    const first = r.items.slice(0, ITEMS_PREVIEW), rest = r.items.slice(ITEMS_PREVIEW);
    return (first.length ? `<ul class="a-items">${first.map((it, i) => li(it, i)).join("")}</ul>` : "")
      + (rest.length ? `<details class="a-more"><summary>+ ${rest.length} more</summary><ul class="a-items">${rest.map((it, i) => li(it, i + ITEMS_PREVIEW)).join("")}</ul></details>` : "");
  };

  /* ---------- Quantity / price (same rules as the Order page) ----------
     A plain number ("3") = that many packs. A weight ("300g") is compared with the
     pack size in the product name ("… - 100g") → 3 packs. "0" = not available. */
  const round2 = (n) => Math.round(n * 100) / 100;
  const UNITS = { g: ["g", 1], kg: ["g", 1000], ml: ["ml", 1], l: ["ml", 1000] };
  function amount(text) {
    const m = String(text).trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(kg|g|ml|l)$/);
    return m ? { base: UNITS[m[2]][0], value: parseFloat(m[1]) * UNITS[m[2]][1] } : null;
  }
  function packSize(name) {
    const all = [...String(name).matchAll(/(\d+(?:\.\d+)?)\s*(kg|g|ml|l)(?![a-z])/gi)];
    return all.length ? { ...amount(all[all.length - 1][1] + all[all.length - 1][2]), text: all[all.length - 1][0].replace(/\s+/g, "") } : null;
  }
  const isCount = (v) => /^\d+(\.\d+)?$/.test(String(v ?? "").trim());
  function multiplier(name, volume) {
    if (isCount(volume)) return parseFloat(volume);
    if (/^0+(\.0+)?\s*[a-z]*$/i.test(String(volume ?? "").trim())) return 0;   // "0kg"
    const want = amount(volume), pack = packSize(name);
    if (!want || !pack || want.base !== pack.base || !pack.value) return null;
    return want.value / pack.value;
  }
  function rateText(name, packPrice, volume) {
    if (isCount(volume)) return `${volume} × ${inr(packPrice)}`;
    const pack = packSize(name);
    return pack ? `${inr(packPrice)} per ${pack.text}` : inr(packPrice);
  }

  function statusPill(s) {
    const k = norm(s);
    return `<span class="status ${STATUS_CLASS[k] || "s-moving"}">${esc(STATUS_LABEL[k] || cap(String(s || "—").trim()))}</span>`;
  }
  // Who set the current status
  function byLine(r) {
    const k = norm(r.status);
    const who = k === DELIVERED && r.deliveredBy ? nameOr(r.deliveredByName, r.deliveredBy)
      : r.statusBy ? nameOr(r.statusByName, r.statusBy) : "";
    return who ? `<span class="a-by">by ${esc(who)}</span>` : "";
  }
  // "Paid ₹2,500 · Pending ₹2,500" / "Paid by cash"
  function payNote(r) {
    const k = norm(r.status);
    if (k === PARTIAL && r.paidAmount != null && r.billTotal != null)
      return `<span class="a-pay">Paid ${esc(inr(r.paidAmount))} · <b>Pending ${esc(inr(Math.max(0, round2(r.billTotal - r.paidAmount))))}</b></span>`;
    if (k === COMPLETED && MODES[r.paymentMode]) return `<span class="a-pay">Paid by ${MODES[r.paymentMode].toLowerCase()}</span>`;
    return "";
  }
  /* ---------- WhatsApp Business for staff / admin ----------
     Android  → opens the WhatsApp Business app (com.whatsapp.w4b); if it isn't installed,
                Android shows its Play Store page (regular WhatsApp is never used).
     iPhone   → whatsapp:// – iOS has no link that picks WhatsApp Business, so iOS chooses
                (on staff iPhones keep only WhatsApp Business installed).
     Computer → wa.me (WhatsApp Web / desktop app). */
  const UA = navigator.userAgent || "";
  const IS_ANDROID = /Android/i.test(UA);
  const IS_IOS = /iPhone|iPad|iPod/i.test(UA) || (/Macintosh/.test(UA) && navigator.maxTouchPoints > 1);
  function businessLink(phone, text) {
    const q = `phone=${phone}&text=${encodeURIComponent(text)}`;
    if (IS_ANDROID) return `intent://send?${q}#Intent;scheme=whatsapp;package=com.whatsapp.w4b;end`;
    if (IS_IOS) return `whatsapp://send?${q}`;
    return `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
  }
  const isWebLink = (url) => /^https:/.test(url);

  /* ---------- WhatsApp update to the partner (after delivery) ----------
     Opens WhatsApp with the message ready; the staff member taps Send there. */
  // Short and simple: order ID, date and where to see the update (no items, no amounts)
  // One short line per status (no items, no amounts) + the link to see the details
  const WA_TEXT = {
    [DELIVERED]: "Your order has been delivered. You can check your order update here:",
    [PENDING]: "Payment for your order is pending. You can check the details here:",
    [PARTIAL]: "We have received part of the payment for your order; the rest is pending. You can check the details here:",
  };
  const hasWa = (r) => !!WA_TEXT[norm(r.status)];
  function statusMessage(r) {
    const k = norm(r.status);
    const when = k === DELIVERED ? r.deliveredAt || r.statusAt : r.statusAt || r.deliveredAt;
    const day = new Date(when || Date.now()).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
    return [
      "*C-Bazaar*",
      `Order ID: ${r.id}`,
      `Date: ${day}`,
      "",
      `${WA_TEXT[k]} ${TRACK_URL.replace(/^https:\/\//, "")}`,
    ].join("\n");
  }
  const waUrl = (r) => /^[6-9]\d{9}$/.test(r.partnerPhone || "") ? businessLink("91" + r.partnerPhone, statusMessage(r)) : "";
  function waBtn(r) {
    const url = waUrl(r);
    return url && hasWa(r) ? `<a class="wa-btn ${STATUS_CLASS[norm(r.status)] || ""}" href="${esc(url)}"${isWebLink(url) ? ` target="_blank" rel="noopener"` : ""} aria-label="Send WhatsApp update to the partner for ${esc(r.id)}">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a9 9 0 0 0-7.8 13.5L3 21l4.6-1.2A9 9 0 1 0 12 3Zm5.2 12.6c-.2.6-1.3 1.2-1.8 1.2-.5.1-1 .2-3.4-.7a11.8 11.8 0 0 1-4.6-4c-.3-.5-1.1-1.6-1.1-3s.7-2.1 1-2.4c.3-.3.6-.3.8-.3h.6c.2 0 .4 0 .6.5l.9 2.1c.1.2.1.4 0 .6l-.4.6-.4.5c-.1.2-.3.3-.1.6.2.3.8 1.4 1.8 2.2 1.2 1.1 2.3 1.4 2.6 1.6.3.1.5.1.7-.1l1-1.2c.2-.3.4-.2.7-.1l2 1c.3.1.5.2.5.3.1.1.1.6-.1 1.1Z"/></svg>
        Send WhatsApp update</a>` : "";
  }

  /* ---------- Admin: bill PDF for completed orders (bill.js) ----------
     "Send bill" makes the PDF (same layout as the sample bill) and opens the phone's
     share sheet → WhatsApp Business → the customer's chat (a web page can't attach a
     file straight into one chat). Where files can't be shared (most computers) the PDF
     is downloaded and the customer's WhatsApp chat opens to attach it.
     "Bill PDF" only downloads it. */
  const WA_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a9 9 0 0 0-7.8 13.5L3 21l4.6-1.2A9 9 0 1 0 12 3Zm5.2 12.6c-.2.6-1.3 1.2-1.8 1.2-.5.1-1 .2-3.4-.7a11.8 11.8 0 0 1-4.6-4c-.3-.5-1.1-1.6-1.1-3s.7-2.1 1-2.4c.3-.3.6-.3.8-.3h.6c.2 0 .4 0 .6.5l.9 2.1c.1.2.1.4 0 .6l-.4.6-.4.5c-.1.2-.3.3-.1.6.2.3.8 1.4 1.8 2.2 1.2 1.1 2.3 1.4 2.6 1.6.3.1.5.1.7-.1l1-1.2c.2-.3.4-.2.7-.1l2 1c.3.1.5.2.5.3.1.1.1.6-.1 1.1Z"/></svg>`;
  const billCache = new Map();   // order ID → { sig, file } (made again if the order changes)
  const billSig = (r) => JSON.stringify([r.items, r.billTotal, r.paymentMode, r.statusAt, partnerOf(r)]);
  function billBtns(r) {
    if (!ADMIN || norm(r.status) !== COMPLETED || !window.cbBill) return "";
    const id = esc(r.id);
    return `<button type="button" class="wa-btn bill-btn" data-bill="${id}" aria-label="Send the bill PDF of ${id} on WhatsApp">${WA_ICON}<span>Send bill</span></button>
            <button type="button" class="edit-btn bill-dl" data-bill-dl="${id}" aria-label="Download the bill PDF of ${id}">⬇ Bill PDF</button>`;
  }
  async function billFile(r) {
    const sig = billSig(r), c = billCache.get(r.id);
    if (c && c.sig === sig) return c.file;
    const products = await loadProducts().catch(() => null);   // market prices for the Discount column
    const blob = await window.cbBill.make({ order: r, partner: partnerOf(r), products });
    const file = new File([blob], window.cbBill.fileName(r, partnerOf(r)), { type: "application/pdf" });
    billCache.set(r.id, { sig, file });
    return file;
  }
  // Message sent with the bill PDF (the bill itself has the order details)
  const billCaption = () => "🙏 Continental Bazaar मधून खरेदी केल्याबद्दल मनःपूर्वक धन्यवाद! ❤️";
  function downloadFile(file) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(file); a.download = file.name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
  if (ADMIN && window.cbBill) window.cbBill.preload();
  rowsEl.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-bill], [data-bill-dl]");
    if (!b || b.disabled || !ADMIN) return;
    const share = "bill" in b.dataset, id = share ? b.dataset.bill : b.dataset.billDl, r = findRow(id);
    if (!r) return;
    const label = b.innerHTML;
    b.disabled = true; b.classList.add("busy");
    if (!billCache.has(id)) b.textContent = "Making bill…";
    let file;
    try { file = await billFile(r); }
    catch (err) {
      console.error("[C-Bazaar] Bill PDF failed:", err);
      toast("Couldn't make the bill. Please try again.");
      return;
    } finally { if (b.isConnected) { b.innerHTML = label; b.disabled = false; b.classList.remove("busy"); } }
    if (!share) { downloadFile(file); toast(`Bill ${id} downloaded`); return; }
    const p = partnerOf(r), who = p.tradeName || p.name || "the partner";
    const phone = /^[6-9]\d{9}$/.test(r.partnerPhone || "") ? r.partnerPhone : "";
    const caption = billCaption(r);
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      // A file can't be sent straight into one chat: the share menu opens, the admin picks
      // WhatsApp Business, then the partner. Their number is copied to paste in WhatsApp's search.
      let copied = false;
      if (phone && navigator.clipboard && navigator.clipboard.writeText) {
        copied = true;
        navigator.clipboard.writeText(phone).catch(() => {});
      }
      toast(`Choose WhatsApp Business → ${who}${phone ? " (" + pretty(phone) + ")" : ""}${copied ? " · number copied, paste it in search" : ""}`);
      try { await navigator.share({ files: [file], text: caption }); return; }
      catch (err) {
        if (err && err.name === "AbortError") return;   // share sheet closed
        if (err && err.name === "NotAllowedError") { toast("Bill ready – tap Send bill again"); return; }   // took too long after the tap
        console.warn("[C-Bazaar] Share failed, downloading instead:", err);
      }
    }
    downloadFile(file);
    const chat = phone ? businessLink("91" + phone, caption) : "";
    toast(`Bill downloaded – attach it in the WhatsApp chat with ${who}`, chat ? { label: "Open WhatsApp chat", href: chat } : null);
  });
  // Items can be changed only while an order is "Order placed" (staff and admin).
  // After delivery they're locked; only an admin can move an order from
  // "Order delivered" back to "Order placed" to correct them.
  const canReopen = (k) => k === PLACED || k === DELIVERED;
  // Admin status flow: Order placed → Order delivered → Payment pending → Partial payment →
  // Order completed. Only step back allowed: Order delivered → Order placed.
  // Same status again only to fix the paid amount (partial) or cash / online (completed).
  const RANK = { [PLACED]: 0, [DELIVERED]: 1, [PENDING]: 2, [PARTIAL]: 3, [COMPLETED]: 4 };
  function canMove(cur, next) {
    if (!(next in RANK)) return false;
    if (next === cur) return next === PARTIAL || next === COMPLETED;
    if (!(cur in RANK)) return true;                       // old / unknown status: any
    if (cur === DELIVERED && next === PLACED) return true;  // reopen to correct items
    if (cur === PLACED) return next === DELIVERED;          // deliver first
    return RANK[next] > RANK[cur];
  }
  function actionsHtml(r) {
    const id = esc(r.id), k = norm(r.status);
    if (ADMIN) {
      const opts = (STATUSES.includes(k) ? "" : `<option value="" selected disabled>${esc(String(r.status || "—"))}</option>`)
        + STATUSES.map((s) => `<option value="${s}"${s === k ? " selected" : ""}${s !== k && !canMove(k, s) ? " disabled" : ""}>${STATUS_LABEL[s]}${s === PLACED && k === DELIVERED ? " (to edit items)" : ""}</option>`).join("");
      const paid = k === PARTIAL && r.paidAmount != null ? r.paidAmount : "";
      const edit = k === PLACED ? `<button type="button" class="edit-btn" data-edit="${id}">✎ Edit items</button>` : "";
      const lockNote = k === DELIVERED ? `<p class="st-lock">🔒 Items locked after delivery. To correct them, move the order back to <b>Order placed</b>.</p>`
        : k === COMPLETED ? `<p class="st-lock">🔒 Completed – the order is closed. Only the payment mode can be corrected.</p>`
        : k in RANK && k !== PLACED ? `<p class="st-lock">🔒 Items locked after delivery. The status can only move forward.</p>` : "";
      const acts = waBtn(r) + billBtns(r) + edit;
      return `${acts ? `<span class="row-actions">${acts}</span>` : ""}
           <div class="st-box" data-st-box="${id}">${lockNote}
             <label class="st-label" for="st-${id}">Change status</label>
             <div class="st-row">
               <select class="st-select" id="st-${id}" data-st="${id}" data-tone="${STATUS_CLASS[k] || ""}">${opts}</select>
               <button type="button" class="st-save" data-st-save="${id}" disabled>Update</button>
             </div>
             <div class="st-extra" data-extra="partial" hidden>
               <label class="st-amt"><span>Paid ₹</span><input type="number" inputmode="decimal" min="1" step="any" placeholder="Amount received" value="${esc(paid)}" aria-label="Amount paid for ${id}" /></label>
               <p class="st-due" aria-live="polite"></p>
             </div>
             <div class="st-extra st-modes" data-extra="mode" role="radiogroup" aria-label="Payment collected by" hidden>
               ${Object.entries(MODES).map(([v, t]) => `<label class="st-chip"><input type="radio" name="pm-${id}" value="${v}"${k === COMPLETED && r.paymentMode === v ? " checked" : ""} /><span>${v === "cash" ? "💵" : "📲"} ${t}</span></label>`).join("")}
             </div>
           </div>`;
    }
    return k === PLACED ? `<span class="row-actions">
             <button type="button" class="edit-btn" data-edit="${id}">✎ Edit items</button>
             <button type="button" class="mark-btn" data-id="${id}">✓ Mark delivered</button>
           </span>` : k === DELIVERED && waBtn(r) ? `<span class="row-actions">${waBtn(r)}</span>` : "";
  }

  function render() {
    if (ADMIN) renderPaySummary();
    TABS.forEach((t) => {
      $("#count" + cap(t.key)).textContent = view(t.key).length;
      $("#tab" + cap(t.key)).setAttribute("aria-selected", String(t.key === tab));
    });
    const T = TABS.find((t) => t.key === tab);
    const byDelivery = tab === "delivered";
    $("#dateHead").textContent = byDelivery ? "Delivered" : "Placed";
    $("#tableCaption").textContent = ADMIN ? T.label + " – all partners" : tab === "placed" ? "Orders waiting for delivery" : "Orders delivered today and yesterday";
    const rows = view(tab);
    tools.hidden = false;
    $("#actCount").innerHTML = ADMIN
      ? `<b>${rows.length}</b>${filtersOn() ? ` of ${(data[tab] || []).length}` : ""} order${(filtersOn() ? (data[tab] || []).length : rows.length) === 1 ? "" : "s"}${filtersOn() ? " · filtered" : ""}${data.capped ? ` · latest ${MAX_ADMIN} loaded` : ""}`
      : `<b>${rows.length}</b> ${tab === "placed" ? "waiting" : "delivered today &amp; yesterday"}`;
    if (!rows.length) return showState(filtersOn() ? "filtered" : "none");
    state.hidden = true;
    card.hidden = false;
    rowsEl.innerHTML = rows.map((r) => {
      const p = partnerOf(r);
      const items = r.items;
      const summary = items.length ? `${items.length} item${items.length === 1 ? "" : "s"}${r.billTotal != null ? " · " + inr(r.billTotal) : ""}` : "—";
      const when = byDelivery ? r.deliveredAt || r.at : r.at;
      const placedNote = byDelivery && r.at ? `<span class="a-by">Placed ${esc(dateText(r.at))}</span>` : "";
      return `
        <tr data-id="${esc(r.id)}">
          <td class="c-id"><span class="a-id">${esc(r.id)}</span>${r.source === "staff" ? `<span class="a-by">by ${esc(nameOr(r.placedByName, r.placedBy) || "staff")}</span>` : ""}</td>
          <td class="c-date">${when ? esc(dateText(when)) : "—"}${placedNote}</td>
          <td class="c-partner a-partner">
            <b>${esc(p.tradeName || p.name || "Partner")}</b>
            ${r.partnerPhone ? `<a class="a-call" href="tel:+91${esc(r.partnerPhone)}">📞 ${esc(pretty(r.partnerPhone))}</a>` : ""}
          </td>
          <td class="c-items">
            <p class="a-sum">${esc(summary)}${r.originalBillTotal != null && r.originalBillTotal !== r.billTotal ? ` <span class="a-was">(was ${esc(inr(r.originalBillTotal))})</span>` : ""}</p>
            ${itemsHtml(r)}
            ${r.editedBy ? `<span class="a-edited">✎ Edited by ${esc(nameOr(r.editedByName, r.editedBy))}${r.editedAt ? " · " + esc(dateText(r.editedAt)) : ""}</span>` : ""}
          </td>
          <td class="c-status">${statusPill(r.status)}<div class="st-info">${payNote(r)}${norm(r.status) === PLACED && !ADMIN ? "" : byLine(r)}${stockNote(r)}</div><div class="st-acts">${actionsHtml(r)}</div></td>
        </tr>`;
    }).join("");
    if (ADMIN) rowsEl.querySelectorAll(".st-box").forEach(readBox);
  }

  /* ---------- Admin: set status (choose, then Update) ----------
     Partial payment asks for the amount paid so far (less than the bill);
     Order completed asks how it was collected (cash / online). */
  function readBox(box) {
    const r = findRow(box.dataset.stBox);
    const sel = $(".st-select", box), next = sel.value, cur = r ? norm(r.status) : "";
    const amtIn = $('[data-extra="partial"] input', box), due = $(".st-due", box);
    const mode = (box.querySelector('[data-extra="mode"] input:checked') || {}).value || "";
    const out = { r, next, valid: !!r && STATUSES.includes(next) && canMove(cur, next), changed: next !== cur, amount: null, mode: "" };
    $('[data-extra="partial"]', box).hidden = next !== PARTIAL;
    $('[data-extra="mode"]', box).hidden = next !== COMPLETED;
    sel.dataset.tone = STATUS_CLASS[next] || "";
    due.textContent = ""; due.classList.remove("bad");
    if (r && next === PARTIAL) {
      const a = round2(Number(amtIn.value));
      const bill = r.billTotal;
      if (amtIn.value.trim() === "" || !Number.isFinite(a)) { out.valid = false; due.textContent = bill != null ? "Bill " + inr(bill) + " – enter the amount received" : ""; }
      else if (bill == null || a <= 0 || a >= bill) { out.valid = false; due.classList.add("bad"); due.textContent = "Enter more than ₹0 and less than the bill (" + inr(bill || 0) + ")"; }
      else { out.amount = a; due.innerHTML = "Pending <b>" + esc(inr(round2(bill - a))) + "</b> of " + esc(inr(bill)); out.changed ||= a !== r.paidAmount; }
    }
    if (r && next === COMPLETED) {
      if (!MODES[mode]) out.valid = false;
      else { out.mode = mode; out.changed ||= mode !== r.paymentMode; }
    }
    $(".st-save", box).disabled = !(out.valid && out.changed);
    return out;
  }
  const onBox = (e) => { const box = e.target.closest(".st-box"); if (box && !e.target.closest(".st-save")) readBox(box); };
  rowsEl.addEventListener("change", onBox);
  rowsEl.addEventListener("input", onBox);
  rowsEl.addEventListener("click", async (e) => {
    const b = e.target.closest(".st-save");
    if (!b || b.disabled || !ADMIN) return;
    const box = b.closest(".st-box"), id = box.dataset.stBox;
    const { r, next, valid, changed, amount, mode } = readBox(box);
    if (!valid || !changed) return;
    const controls = [...box.querySelectorAll("select, input, button")];
    controls.forEach((c) => (c.disabled = true)); b.textContent = "Saving…";
    try {
      const fields = (fs) => {
        const upd = { status: next, statusAt: fs.serverTimestamp(), statusBy: user.phone, statusByName: myName };
        if (next === DELIVERED) Object.assign(upd, { deliveredAt: fs.serverTimestamp(), deliveredBy: user.phone, deliveredByName: myName });
        if (next === PARTIAL) upd.paidAmount = amount;
        if (next === COMPLETED) upd.paymentMode = mode;
        return upd;
      };
      let res = null;
      if (next === DELIVERED && norm(r.status) === PLACED) {
        res = await deliverWithStock(id, fields);   // + stock
        Object.assign(r, { stockSkipped: res.upd.stockSkipped || [] }, res.upd.stockDeducted ? { stockDeducted: res.upd.stockDeducted } : {});
      } else {
        const { db, fs } = await firestore();
        await fs.updateDoc(fs.doc(db, ORDERS, id), fields(fs));
      }
      const now = Date.now();
      Object.assign(r, { status: next, statusAt: now, statusBy: user.phone, statusByName: myName },
        next === DELIVERED ? { deliveredAt: now, deliveredBy: user.phone, deliveredByName: myName } : {},
        next === PARTIAL ? { paidAmount: amount } : {}, next === COMPLETED ? { paymentMode: mode } : {});
      data = { ...group(data.all), capped: data.capped };
      render();
      const url = hasWa(r) ? waUrl(r) : "";
      if (next === PLACED) { toast(`${id} moved back to Order placed – you can edit the items now`); return; }
      toast(`${id} → ${STATUS_LABEL[next]}${next === PARTIAL ? " · pending " + inr(round2(r.billTotal - amount)) : next === COMPLETED ? " · " + MODES[mode] : ""}`, url ? { label: "Send WhatsApp update", href: url } : null, stockWarn(res));
    } catch (err) {
      console.error("[C-Bazaar] Could not update order:", err);
      controls.forEach((c) => (c.disabled = false)); b.textContent = "Update"; readBox(box);
      if (err && (err.code === "permission-denied" || err.code === "not-found")) {
        toast("This order can't be changed (maybe already updated). Refreshing…");
        load();
      } else toast("Couldn't save. Please check your internet connection and try again.");
    }
  });

  /* ---------- Stock: reduced when an order is delivered ----------
     All stock numbers live in ONE document, inventory/stock { stock: { SKU: qty } }, in each
     product's unit (Gram, Kilo Gram, Liter, Unit…). Delivering an order (Placed → Delivered,
     by staff or admin) saves the order AND the stock in one step (a transaction): both or
     neither. The order remembers what it took (stockDeducted). After a correction
     (Delivered → Placed → edit → Delivered) only the DIFFERENCE is applied, so stock always
     matches the latest items. Stock may go below zero (shown in red, never blocks delivery).
     Items that can't be converted to the product's unit are skipped and listed. */
  const INVENTORY = ["inventory", "stock"];
  const round3 = (n) => Math.round(n * 1000) / 1000;
  function unitInfo(unit) {
    const u = String(unit || "").toLowerCase().replace(/[\s.]/g, "");
    if (/^(g|gm|gms|gram|grams|gramme)$/.test(u)) return { base: "g", factor: 1 };
    if (/^(kg|kgs|kilo|kilos|kilogram|kilograms)$/.test(u)) return { base: "g", factor: 1000 };
    if (/^(ml|millilitre|milliliter|millilitres|milliliters)$/.test(u)) return { base: "ml", factor: 1 };
    if (/^(l|ltr|ltrs|litre|liter|litres|liters)$/.test(u)) return { base: "ml", factor: 1000 };
    return { base: "count", factor: 1 };
  }
  // How much of a product's stock (in its unit) one order line uses; null = can't be worked out
  function soldQty(p, volume) {
    const v = String(volume ?? "").trim().toLowerCase().replace(/\s+/g, "");
    if (/^\d+(\.\d+)?$/.test(v)) {                // "3" = 3 packs × pack quantity
      const n = parseFloat(v);
      if (!n) return 0;                              // 0 · Not available
      const q = Number(p.quantity);
      return q > 0 ? round3(n * q) : unitInfo(p.unit).base === "count" ? n : null;
    }
    const a = amount(v), u = unitInfo(p.unit);       // "300g" → in Gram / Kilo Gram…
    if (!a || u.base !== a.base) return null;
    return round3(a.value / u.factor);
  }
  // { deducted: { SKU: qty }, skipped: ["name", …] } for a list of order items
  function stockFor(items, products) {
    const deducted = {}, skipped = [];
    (Array.isArray(items) ? items : []).forEach((it) => {
      const p = it && it.sku ? products.get(String(it.sku)) : null;
      const q = p ? soldQty(p, it.volume) : null;
      if (q == null) { if (String(it && it.volume).trim() !== "0") skipped.push(String((it && it.name) || (it && it.sku) || "item")); return; }
      if (q) deducted[it.sku] = round3((deducted[it.sku] || 0) + q);
    });
    return { deducted, skipped: [...new Set(skipped)] };
  }
  // Placed → Delivered together with the stock. statusFields(fs) = the order's status fields.
  async function deliverWithStock(id, statusFields) {
    const { db, fs } = await firestore();
    const pSnap = await fs.getDocs(fs.collection(db, "products"));   // unit + pack quantity (hidden ones too)
    const products = new Map(pSnap.docs.map((d) => [d.id, d.data()]));
    const orderRef = fs.doc(db, ORDERS, id), invRef = fs.doc(db, ...INVENTORY);
    return fs.runTransaction(db, async (tx) => {
      const oSnap = await tx.get(orderRef);
      if (!oSnap.exists() || norm(oSnap.data().status) !== PLACED) throw Object.assign(new Error("Order already changed"), { code: "permission-denied" });
      const invSnap = await tx.get(invRef);
      const o = oSnap.data();
      const upd = { ...statusFields(fs) };
      const res = { upd, below: [], noInventory: false };
      if (!invSnap.exists()) {                       // Inventory Master never opened: stock not set up yet
        upd.stockSkipped = ["all items – inventory not set up"];
        res.noInventory = true;
        tx.update(orderRef, upd);
        return res;
      }
      const { deducted, skipped } = stockFor(o.items, products);
      const prev = o.stockDeducted && typeof o.stockDeducted === "object" ? o.stockDeducted : {};
      const moves = {};
      new Set([...Object.keys(prev), ...Object.keys(deducted)]).forEach((sku) => {
        const m = round3((deducted[sku] || 0) - (Number(prev[sku]) || 0));
        if (m) moves[sku] = m;
      });
      Object.assign(upd, { stockDeducted: deducted, stockMoves: moves, stockSkipped: skipped });
      tx.update(orderRef, upd);
      if (Object.keys(moves).length) {
        const cur = (invSnap.data() || {}).stock || {};
        const next = { ...cur };
        for (const sku of Object.keys(moves)) {
          next[sku] = round3((Number(cur[sku]) || 0) - moves[sku]);
          if (next[sku] < 0) { const p = products.get(sku) || {}; res.below.push(`${p.name || sku} (${next[sku].toLocaleString("en-IN")} ${p.unit || ""})`.replace(/ \)$/, ")")); }
        }
        tx.update(invRef, { stock: next, lastOrder: id, updatedAt: fs.serverTimestamp(), updatedBy: user.phone, updatedByName: myName });
      }
      return res;
    });
  }
  // Red line under the toast: below zero / not counted
  function stockWarn(res) {
    if (!res) return "";
    if (res.noInventory) return "⚠ Stock not reduced: open Inventory Master once (admin) to set it up.";
    const w = [];
    if (res.below.length) w.push("⚠ Below zero – recount: " + res.below.join(", "));
    if (res.upd.stockSkipped && res.upd.stockSkipped.length) w.push("⚠ Stock not reduced for: " + res.upd.stockSkipped.join(", "));
    return w.join(" · ");
  }
  // On the order row (staff + admin): items whose stock wasn't reduced
  function stockNote(r) {
    return r.stockSkipped && r.stockSkipped.length && norm(r.status) !== PLACED
      ? `<span class="a-stock">⚠ Stock not reduced for: ${esc(r.stockSkipped.join(", "))}</span>` : "";
  }

  /* ---------- Mark delivered (tap, then tap again to confirm) ---------- */
  let armed = null, armT = null;
  function disarm() {
    if (armed && armed.isConnected) { armed.classList.remove("confirm"); armed.textContent = "✓ Mark delivered"; }
    armed = null; clearTimeout(armT);
  }
  rowsEl.addEventListener("click", (e) => {
    const ed = e.target.closest(".edit-btn");
    if (ed) { disarm(); openEditor(ed.dataset.edit, ed); }
  });
  rowsEl.addEventListener("click", async (e) => {
    const b = e.target.closest(".mark-btn");
    if (!b || b.disabled) return;
    if (armed !== b) {                      // first tap: ask to confirm
      disarm();
      armed = b; b.classList.add("confirm"); b.textContent = "Tap again to confirm";
      armT = setTimeout(disarm, CONFIRM_MS);
      return;
    }
    disarm();
    const id = b.dataset.id;
    b.disabled = true; b.textContent = "Saving…";
    try {
      const res = await deliverWithStock(id, (fs) => ({ status: DELIVERED, deliveredAt: fs.serverTimestamp(), deliveredBy: user.phone, deliveredByName: myName }));
      const i = data.placed.findIndex((r) => r.id === id);
      if (i >= 0) {
        const [r] = data.placed.splice(i, 1);
        data.delivered.unshift({ ...r, status: DELIVERED, deliveredAt: Date.now(), deliveredBy: user.phone, deliveredByName: myName,
          stockDeducted: res.upd.stockDeducted || r.stockDeducted, stockSkipped: res.upd.stockSkipped || [] });
      }
      render();
      const done = findRow(id), url = done && waUrl(done);
      toast(`${id} marked as delivered`, url ? { label: "Send WhatsApp update", href: url } : null, stockWarn(res));
    } catch (err) {
      console.error("[C-Bazaar] Could not update order:", err);
      b.disabled = false; b.textContent = "✓ Mark delivered";
      if (err && (err.code === "permission-denied" || err.code === "not-found")) {
        toast("This order can't be changed (maybe already updated). Refreshing…");
        load();
      } else toast("Couldn't save. Please check your internet connection and try again.");
    }
  });

  /* ---------- Edit items: volume tags + add items (no typing) ---------- */
  const edWrap = $("#edWrap"), edList = $("#edList"), edSave = $("#edSave"), edMsg = $("#edMsg");
  const edAdd = $("#edAdd"), edPicker = $("#edPicker"), edPickList = $("#edPickList");
  const HIDDEN_STATUSES = ["inactive", "hidden", "disabled"];
  const ZERO = "0";                         // the "Not available" tag
  let ed = null;   // { order, lines: [{ item, orig, product, volume, packPrice, isNew }], opener }
  let productsP = null;                     // today's products (loaded when the editor first opens)

  function loadProducts() {
    return (productsP ||= firestore().then(({ db, fs }) => fs.getDocs(fs.collection(db, "products"))).then((snap) => {
      const m = new Map();
      snap.docs.forEach((d) => {
        const p = { id: d.id, ...d.data() };
        if (p.name && Number.isFinite(Number(p.price)) && !HIDDEN_STATUSES.includes(String(p.status || "active").toLowerCase())) m.set(p.id, p);
      });
      return m;
    }).catch((e) => { productsP = null; throw e; }));
  }
  const volumesOf = (p) => {
    const v = p && Array.isArray(p.volumes) ? p.volumes.map((x) => String(x).trim()).filter(Boolean) : [];
    return v.length ? v : ["1"];
  };
  const linePrice = (l) => {
    if (!l.volume || l.packPrice == null) return null;
    const m = multiplier(l.item ? l.item.name : l.product.name, l.volume);
    return m == null ? null : round2(l.packPrice * m);
  };

  async function openEditor(id, opener) {
    const order = findRow(id);
    if (!order || norm(order.status) !== PLACED) return;   // items: only while "Order placed"
    const p = partnerOf(order);
    $("#edSub").textContent = order.id + " · " + (p.tradeName || p.name || "Partner");
    ed = { order, lines: [], opener, loading: true };
    edList.innerHTML = `<li class="ed-loading">Loading today's products…</li>`;
    edPicker.hidden = true; edAdd.hidden = false; edAdd.disabled = true;
    edMsg.textContent = ""; edSave.disabled = true; edSave.textContent = "Save changes";
    edWrap.hidden = false;
    document.body.classList.add("ed-open");
    let products;
    try { products = await loadProducts(); }
    catch (err) {
      console.error("[C-Bazaar] Could not load products:", err);
      edList.innerHTML = `<li class="ed-loading">Couldn't load products. Please check your internet connection and try again.</li>`;
      return;
    }
    if (!ed || ed.order !== order) return;   // closed meanwhile
    const origItems = order.originalItems || order.items;
    ed.lines = order.items.map((item, i) => {
      const orig = origItems[i] || null;
      const product = products.get(item.sku) || null;
      // price of 1 pack: from the customer's order (what they agreed), else today's price
      const base = orig && typeof orig.price === "number" ? orig : (typeof item.price === "number" ? item : null);
      const m = base ? multiplier(item.name, base.volume) : null;
      const packPrice = base && m > 0 ? base.price / m : product ? Number(product.price) : null;
      return { item, orig, product, volume: String(item.volume ?? ""), packPrice, isNew: false };
    });
    ed.loading = false;
    edAdd.disabled = false;
    drawEditor();
    setTimeout(() => (edList.querySelector("input:checked") || $(".ed-x")).focus(), 50);
  }

  function tagsFor(l, i) {
    let vols = l.product ? volumesOf(l.product) : [];
    if (!l.isNew && l.volume && l.volume !== ZERO && multiplier(l.item.name, l.volume) !== 0 && !vols.includes(l.volume)) vols = [l.volume, ...vols];
    if (!l.product && !vols.length && l.volume) vols = [l.volume];
    const tag = (v, label) => `
      <label class="vol-tag${v === ZERO ? " vol-zero" : ""}">
        <input type="radio" name="ed${i}" value="${esc(v)}"${v === l.volume || (v === ZERO && !l.isNew && multiplier(l.item.name, l.volume) === 0) ? " checked" : ""} />
        <span>${esc(label)}</span>
      </label>`;
    return vols.map((v) => tag(v, v)).join("") + (l.isNew ? "" : tag(ZERO, "0 · Not available"));
  }

  function drawEditor() {
    edList.innerHTML = ed.lines.map((l, i) => {
      const name = l.item ? l.item.name : l.product.name;
      const ordered = l.isNew ? "New item" : l.orig ? "Ordered: " + qtyText(l.orig.volume) : "Added earlier";
      return `
        <li class="ed-item${l.isNew ? " is-new" : ""}" data-i="${i}">
          <p class="ed-name">${esc(name)}</p>
          <span class="ed-price" data-price></span>
          <p class="ed-meta">${esc(ordered)}${l.packPrice != null ? " · " + esc(inr(l.packPrice)) + " per pack" : ""}${!l.product && !l.isNew ? " · not in today's list" : ""}</p>
          ${l.isNew ? `<button type="button" class="ed-undo" data-undo aria-label="Take ${esc(name)} off again">✕</button>` : ""}
          <div class="vol-tags ed-tags" role="radiogroup" aria-label="Quantity of ${esc(name)}">${tagsFor(l, i)}</div>
        </li>`;
    }).join("");
    refreshEditor();
  }

  function changedLines() {
    return ed.lines.filter((l) => l.isNew || l.volume !== String(l.item.volume ?? ""));
  }

  function refreshEditor() {
    if (!ed || ed.loading) return false;
    let total = 0;
    ed.lines.forEach((l, i) => {
      const li = edList.querySelector(`.ed-item[data-i="${i}"]`);
      const price = linePrice(l);
      $("[data-price]", li).textContent = price != null ? inr(price) : l.volume ? "—" : "Choose";
      if (price != null) total += price;
      li.classList.toggle("zero", multiplier(l.item ? l.item.name : l.product.name, l.volume) === 0);
      li.classList.toggle("changed", !l.isNew && l.volume !== String(l.item.volume ?? ""));
    });
    $("#edTotal").textContent = inr(round2(total));
    const was = ed.order.originalBillTotal != null ? ed.order.originalBillTotal : ed.order.billTotal;
    $("#edOld").textContent = was != null && round2(total) !== was ? "Customer ordered " + inr(was) : "";
    const missing = ed.lines.some((l) => !l.volume);
    edSave.disabled = missing || !changedLines().length;
    edMsg.textContent = missing ? "Choose a quantity for the new item." : "";
    return !missing;
  }

  edList.addEventListener("change", (e) => {
    const r = e.target.closest('input[type="radio"]');
    if (!r) return;
    ed.lines[+r.closest(".ed-item").dataset.i].volume = r.value;
    refreshEditor();
  });
  edList.addEventListener("click", (e) => {
    if (!e.target.closest("[data-undo]")) return;
    ed.lines.splice(+e.target.closest(".ed-item").dataset.i, 1);   // only items added just now
    drawEditor();
  });

  // + Add item: tap a product from today's list
  edAdd.addEventListener("click", async () => {
    const products = await loadProducts().catch(() => null);
    if (!products || !ed) return;
    const inBill = new Set(ed.lines.map((l) => (l.item ? l.item.sku : l.product.id)));
    const list = [...products.values()].filter((p) => !inBill.has(p.id))
      .sort((a, b) => (a.sortOrder ?? 1e9) - (b.sortOrder ?? 1e9) || String(a.name).localeCompare(String(b.name)));
    edPickList.innerHTML = list.length
      ? list.map((p) => `<li><button type="button" class="ed-pick" data-pick="${esc(p.id)}"><span>${esc(p.name)}</span><b>${esc(inr(p.price))}</b></button></li>`).join("")
      : `<li class="ed-loading">Every product is already in this bill.</li>`;
    edPicker.hidden = false; edAdd.hidden = true;
    (edPickList.querySelector("button") || $("#edPickClose")).focus();
  });
  edPickList.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-pick]");
    if (!b) return;
    const p = (await loadProducts()).get(b.dataset.pick);
    if (!p) return;
    ed.lines.push({ item: null, orig: null, product: p, volume: "", packPrice: Number(p.price), isNew: true });
    edPicker.hidden = true; edAdd.hidden = false;
    drawEditor();
    const last = edList.lastElementChild;
    if (last.scrollIntoView) last.scrollIntoView({ block: "nearest" });
    last.querySelector("input").focus();
  });
  $("#edPickClose").addEventListener("click", () => { edPicker.hidden = true; edAdd.hidden = false; edAdd.focus(); });

  function closeEditor() {
    if (edWrap.hidden) return;
    edWrap.hidden = true;
    document.body.classList.remove("ed-open");
    const back = ed && ed.opener && ed.opener.isConnected ? ed.opener : null;
    ed = null;
    if (back) back.focus();
  }
  edWrap.addEventListener("click", (e) => { if (e.target.closest("[data-close]") && !edSave.classList.contains("saving")) closeEditor(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !edWrap.hidden && !edSave.classList.contains("saving")) closeEditor(); });

  edSave.addEventListener("click", async () => {
    if (!ed || !refreshEditor() || !changedLines().length) return;
    const order = ed.order;
    const items = ed.lines.map((l) => {
      if (l.isNew) {
        return { sku: l.product.id, name: l.product.name, volume: l.volume, rate: rateText(l.product.name, l.packPrice, l.volume), price: linePrice(l) };
      }
      if (l.volume === String(l.item.volume ?? "")) return l.item;               // unchanged
      const price = linePrice(l);
      return { ...l.item, volume: l.volume, rate: l.packPrice != null ? rateText(l.item.name, l.packPrice, l.volume) : l.item.rate, price };
    });
    const billTotal = round2(items.reduce((sum, it) => sum + (typeof it.price === "number" ? it.price : 0), 0));
    edSave.disabled = true; edSave.classList.add("saving"); edSave.textContent = "Saving…";
    try {
      const { db, fs } = await firestore();
      const originalItems = order.originalItems || order.items;              // the customer's order, kept as it was
      const originalBillTotal = order.originalBillTotal != null ? order.originalBillTotal : order.billTotal;
      await fs.updateDoc(fs.doc(db, ORDERS, order.id), {
        items, itemCount: items.length, billTotal, originalItems, originalBillTotal,
        editedAt: fs.serverTimestamp(), editedBy: user.phone, editedByName: myName,
      });
      Object.assign(order, { originalItems, originalBillTotal, items, billTotal, editedBy: user.phone, editedByName: myName, editedAt: Date.now() });
      edSave.classList.remove("saving");
      closeEditor();
      toast(`${order.id} updated · new total ${inr(billTotal)}`);
      render();
    } catch (err) {
      console.error("[C-Bazaar] Could not save item changes:", err);
      edSave.classList.remove("saving"); edSave.disabled = false; edSave.textContent = "Save changes";
      if (err && (err.code === "permission-denied" || err.code === "not-found")) {
        edMsg.textContent = "This order can't be edited any more (maybe it was just delivered). Refreshing the list…";
        setTimeout(() => { closeEditor(); load(); }, 1800);
      } else edMsg.textContent = "Couldn't save. Please check your internet connection and try again.";
    }
  });

  /* ---------- Tabs ---------- */
  function setTab(t) { tab = t; disarm(); render(); }

  /* ---------- Load ---------- */
  let loading = false, loadedAt = 0;
  // Someone is in the middle of something on this page: hold live updates until they're done
  function busy() {
    if (!edWrap.hidden || armed) return true;
    if ([...rowsEl.querySelectorAll(".st-save, .mark-btn")].some((b) => /Saving/.test(b.textContent))) return true;
    if ([...rowsEl.querySelectorAll(".st-save")].some((b) => !b.disabled)) return true;          // status chosen, not saved yet
    const a = document.activeElement;
    return !!(a && rowsEl.contains(a) && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName));         // typing an amount
  }
  let pending = null;
  function applyLive(next) {
    if (busy()) { pending = next; return; }
    pending = null;
    data = next;
    if (ADMIN) fillFilters();
    render();
  }
  setInterval(() => {
    if (pending && !busy()) applyLive(pending);
    // staff: after midnight, "today & yesterday" moves on a day
    if (!ADMIN && watchDay && startOfYesterday().getTime() !== watchDay && !loading && !busy()) load();
  }, 1500);
  function errorText(err) {
    return err instanceof SetupError ? err.message
      : err && err.code === "permission-denied" ? "Staff access isn't set up yet. Please publish the latest database rules."
      : err && err.code === "failed-precondition" ? "Order list is being set up. Please try again in a few minutes."
      : "";
  }
  async function load() {
    if (loading) return;
    loading = true;
    disarm();
    stopWatching(); pending = null;
    $("#liveDot").hidden = true;
    showState("loading");
    $("#refreshBtn").disabled = true;
    let timer;
    try {
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Timed out loading orders")), LOAD_TIMEOUT_MS); });
      data = await Promise.race([watchAll((next, err) => {
        if (err) { console.error("[C-Bazaar] Live updates stopped:", err); $("#liveDot").hidden = true; toast("Live updates stopped. Tap Refresh."); return; }
        applyLive(next);
      }), timeout]);
      loadedAt = Date.now();
      if (ADMIN) fillFilters();
      render();
      $("#liveDot").hidden = false;
    } catch (err) {
      console.error("[C-Bazaar] Could not load orders:", err);
      stopWatching();
      showState("error", errorText(err));
    } finally {
      clearTimeout(timer);
      loading = false;
      $("#refreshBtn").disabled = false;
    }
  }
  $("#retryBtn").addEventListener("click", load);
  $("#refreshBtn").addEventListener("click", load);
  window.addEventListener("pagehide", stopWatching);
  load();
})();
